/** The diff table: hunks, gaps, context expansion and inline rows. `tableRows` lays the rows out as data, `DiffTable` draws them; the Files tab and the guide both use the pair. */
import { type ReactNode, useLayoutEffect, useRef } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import type { Annotation } from '../../../core/forge.js';
import { readLines } from '../../../core/readLines.js';
import type { DiffLine, FileDiff } from '../../../core/unifiedDiff.js';
import { icons } from '../../icons.js';
import type { DiffSide } from '../../protocol.js';
import { Fill, IconButton } from '../bridge.js';
import { citedLines } from '../guide/model.js';
import { prefs, received } from '../state.js';
import { composerBox } from '../threads/composer.js';
import { threadBox } from '../threads/threadBox.js';
import type { Composer, Thread } from '../types.js';
import { linesFit } from './filters.js';
import { annotationBox, annotationsOf, unmarkRead } from './marks.js';
import { renderFiles } from './render.js';
import { cellLines, markSpans } from './selection.js';
import { contextLines, expand, expansion, gapsOf, openReads, pairs } from './table.js';

type Sel = { readonly old: boolean; readonly new: boolean };
type DiffRow = readonly (DiffLine | undefined)[];

/** One row of a diff table, as data. */
export type RowSpec =
  | { readonly kind: 'line'; readonly key: string; readonly line: DiffLine; readonly sel: boolean }
  | { readonly kind: 'pair'; readonly key: string; readonly left: DiffLine | undefined; readonly right: DiffLine | undefined; readonly sel: Sel }
  | { readonly kind: 'inline'; readonly key: string; readonly className: string; readonly make: () => Node }
  | { readonly kind: 'read'; readonly key: string; readonly count: number; readonly runKey: string; readonly open: boolean; readonly ids: readonly string[] }
  | { readonly kind: 'gap'; readonly key: string; readonly tools: readonly { readonly label: string; readonly title: string; readonly onClick: () => void }[]; readonly text: string | undefined }
  | { readonly kind: 'header'; readonly key: string; readonly text: string };

const step = 20;

/**
 * The rows of a diff table, with each thread of `threads` that sits on a shown line added to `placed`.
 * `expandKey` names where shown context lines are kept; a guide step passes its own so its slice does not share the file's.
 * Without `gaps` it has only the lines, with no hunk headers or rows that show hidden lines.
 */
export function tableRows(file: FileDiff, threads: readonly Thread[], placed: Set<string>, draft: Composer | null | undefined = prefs.composer?.path === file.path ? prefs.composer : undefined, expandKey = file.path, gaps = true): RowSpec[] {
  const out: RowSpec[] = [];
  const keys = new Set<string>();
  const push = (row: RowSpec): void => {
    let key = row.key;
    for (let count = 1; keys.has(key); count++) key = row.key + '#' + count;
    keys.add(key);
    out.push(key === row.key ? row : { ...row, key });
  };
  const single = file.change === 'unchanged';
  const split = prefs.layout === 'split' && !single;
  const notes = annotationsOf(file.path);
  const shownNotes = new Set<Annotation>();
  const selected = (side: DiffSide, line: number | undefined): boolean => line !== undefined && draft?.side === side && draft.start <= line && line <= draft.end;
  const add = (row: RowSpec, covers: readonly (readonly [DiffSide, number | undefined])[], hidden: boolean): void => {
    if (!hidden) push(row);
    for (const [side, line] of covers) {
      if (line === undefined) continue;
      for (const thread of threads) {
        if (placed.has(thread.id) || thread.outdated || thread.side !== side || thread.endLine !== line || !linesFit(side)) continue;
        placed.add(thread.id);
        push({ kind: 'inline', key: 't:' + thread.id, className: 'inline', make: () => threadBox(thread) });
      }
      if (side === 'new' && !hidden) {
        for (const note of notes) {
          if (note.endLine !== line || shownNotes.has(note)) continue;
          shownNotes.add(note);
          push({ kind: 'inline', key: 'n:' + note.endLine, className: 'inline annotation', make: () => annotationBox(note) });
        }
      }
      if (draft?.side === side && draft.end === line) push({ kind: 'inline', key: 'composer', className: 'inline', make: () => composerBox(draft) });
    }
  };
  const lineRow = (line: DiffLine, hidden = false): void => {
    add({ kind: 'line', key: 'l:' + (line.oldLine ?? '') + ':' + (line.newLine ?? ''), line, sel: selected('old', line.oldLine) || selected('new', line.newLine) }, [['old', line.oldLine], ['new', line.newLine]], hidden);
  };
  const pairRow = (left: DiffLine | undefined, right: DiffLine | undefined, hidden = false): void => {
    add({ kind: 'pair', key: 'p:' + (left?.oldLine ?? '') + ':' + (right?.newLine ?? ''), left, right, sel: { old: selected('old', left?.oldLine), new: selected('new', right?.newLine) } }, [['old', left?.oldLine], ['new', right?.newLine]], hidden);
  };
  const contextRow = (newLine: number, offset: number): void => {
    const html = contextLines.get(file.path)?.[newLine - 1];
    if (html === undefined) return;
    const line: DiffLine = { kind: 'context', oldLine: newLine + offset, newLine, html };
    if (split) pairRow(line, line);
    else lineRow(line);
  };
  const gapList = gapsOf(file);
  const read = readLines(file, received.readRanges);
  const expander = (gap: { readonly from: number; readonly to: number; readonly last?: true }, index: number, header?: string): void => {
    const size = gap.to - gap.from + 1;
    const shown = expansion(expandKey, index);
    const hidden = size - shown.top - shown.bottom;
    const tools: { label: string; title: string; onClick: () => void }[] = [];
    if (hidden > 0 && received.atHead) {
      if (hidden <= step && !gap.last) tools.push({ label: '↕', title: 'Show ' + hidden + ' hidden lines', onClick: () => expand(file, expandKey, index, hidden, 0) });
      else {
        if (index > 0) tools.push({ label: '↓', title: 'Show ' + step + ' more lines below', onClick: () => expand(file, expandKey, index, step, 0) });
        if (!gap.last) tools.push({ label: '↑', title: 'Show ' + step + ' more lines above', onClick: () => expand(file, expandKey, index, 0, step) });
      }
    }
    const text = header && shown.bottom === 0 ? header : hidden > 0 ? (Number.isFinite(hidden) ? hidden + ' more lines' : 'Rest of the file') : undefined;
    if (hidden > 0 || (header && size <= 0)) push({ kind: 'gap', key: 'g:' + index, tools, text });
  };
  const gapRows = (gap: ReturnType<typeof gapsOf>[number], index: number, header?: string): void => {
    const size = gap.to - gap.from + 1;
    const shown = expansion(expandKey, index);
    if (size <= 0) {
      if (header) expander({ from: 1, to: 0 }, index, header);
      return;
    }
    if (!contextLines.has(file.path) || !received.atHead) { expander(gap, index, header); return; }
    const top = Math.min(shown.top, size);
    const bottom = Math.min(shown.bottom, size - top);
    for (let line = gap.from; line < gap.from + top; line++) contextRow(line, gap.offset);
    expander(gap, index, header);
    for (let line = gap.to - bottom + 1; line <= gap.to; line++) contextRow(line, gap.offset);
  };
  const draw = (row: DiffRow, hidden: boolean): void => {
    if (split) pairRow(row[0], row[1], hidden);
    else if (row[0]) lineRow(row[0], hidden);
  };
  const isRead = (row: DiffRow): boolean => row.every((line) => !line || read.has(line));
  file.hunks.forEach((hunk, index) => {
    const gap = gapList[index];
    // An unchanged file is one hunk of every line, so it has no header or gaps to show.
    if (gaps && file.change !== 'unchanged' && gap) gapRows(gap, index, hunk.header);
    else if (gaps && file.change !== 'unchanged') push({ kind: 'header', key: 'h:' + index, text: hunk.header });
    const rows: DiffRow[] = split ? pairs(hunk) : hunk.lines.map((line) => [line]);
    for (let at = 0; at < rows.length;) {
      const row = rows[at];
      if (row && !isRead(row)) { draw(row, false); at += 1; continue; }
      let end = at;
      while (end < rows.length && isRead(rows[end] ?? [])) end += 1;
      const run = rows.slice(at, end);
      const lines = [...new Set(run.flat().filter((line): line is DiffLine => line !== undefined))];
      const runKey = file.path + ':' + (lines[0]?.oldLine ?? '') + ':' + (lines[0]?.newLine ?? '');
      const open = openReads.has(runKey);
      push({ kind: 'read', key: 'r:' + runKey, count: lines.length, runKey, open, ids: [...new Set(lines.flatMap((line) => read.get(line) ?? []))] });
      for (const hiddenRow of run) draw(hiddenRow, !open);
      at = end;
    }
  });
  const last = gapList[file.hunks.length];
  if (gaps && last && file.change !== 'added' && file.change !== 'deleted' && file.change !== 'unchanged') gapRows(last, file.hunks.length);
  return out;
}

/** A diff table drawn from `tableRows`; a new `version` builds the rows' threads and boxes again. */
export function DiffTable({ file, rows, threads, draft, version }: { readonly file: FileDiff; readonly rows: readonly RowSpec[]; readonly threads: readonly Thread[]; readonly draft: Composer | null | undefined; readonly version: string }): ReactNode {
  const node = useRef<HTMLTableElement>(null);
  const single = file.change === 'unchanged';
  const split = prefs.layout === 'split' && !single;
  const widths = split ? ['num', '', 'num', ''] : single ? ['num', ''] : ['num', 'num', ''];
  const cited = citedLines(file.path);
  const fits = { old: linesFit('old'), new: linesFit('new') };
  useLayoutEffect(() => {
    if (!node.current) return;
    markSpans(node.current, [
      ...threads.flatMap((thread) => thread.source === 'local' && thread.path === file.path && thread.columns !== undefined && thread.marked !== undefined && !thread.archived
        ? [{ side: thread.side, start: thread.startLine, end: thread.endLine, columns: thread.columns, text: thread.marked, thread: thread.id }] : []),
      // GitHub takes whole lines, so a draft for it marks none.
      ...draft?.columns !== undefined && draft.target !== 'github' ? [{ side: draft.side, start: draft.start, end: draft.end, columns: draft.columns }] : [],
    ]);
  });
  const path = file.path;
  return <table ref={node}>
    <colgroup>{widths.map((name, index) => <col key={index} className={name || undefined} />)}</colgroup>
    {rows.map((row) => {
      switch (row.kind) {
        case 'line': return <LineRow key={row.key} line={row.line} path={path} single={single} sel={row.sel} citedNew={row.line.newLine !== undefined && cited.has(row.line.newLine)} fitOld={fits.old} fitNew={fits.new} />;
        case 'pair': return <PairRow key={row.key} left={row.left} right={row.right} path={path} sel={row.sel} citedNew={row.right?.newLine !== undefined && cited.has(row.right.newLine)} fitOld={fits.old} fitNew={fits.new} />;
        case 'inline': return <tr key={row.key} className={row.className}><Fill as="td" colSpan={widths.length} version={version} make={() => [row.make()]} /></tr>;
        case 'header': return <tr key={row.key} className="hunk"><td colSpan={widths.length}>{row.text}</td></tr>;
        case 'gap': return <tr key={row.key} className="hunk"><td colSpan={widths.length}>
          {row.tools.length ? <span className="expand">{row.tools.map((tool) => <button key={tool.label} title={tool.title} onClick={tool.onClick}>{tool.label}</button>)}</span> : null}
          {row.text === undefined ? null : <span>{row.text}</span>}
        </td></tr>;
        case 'read': return <tr key={row.key} className="read-run"><td colSpan={widths.length}>
          <span className="read-label" title={row.open ? 'Hide these lines' : 'Show these lines'} onClick={() => {
            if (row.open) openReads.delete(row.runKey);
            else openReads.add(row.runKey);
            renderFiles([path]);
          }}><span className={row.open ? 'chevron' : 'chevron closed'} /><span className="state-icon " dangerouslySetInnerHTML={{ __html: icons.check }} />{row.count + (row.count === 1 ? ' line read' : ' lines read')}</span>
          <IconButton svg={icons.close} label="Unmark" onClick={() => { unmarkRead(row.ids); renderFiles([path]); }} />
        </td></tr>;
      }
    })}
  </table>;
}

/** A diff table as a DOM element, for code the guide still draws without React. */
export function table(file: FileDiff, threads: readonly Thread[], placed: Set<string>, draft: Composer | null | undefined = prefs.composer?.path === file.path ? prefs.composer : undefined, expandKey = file.path, gaps = true): HTMLTableElement {
  const host = document.createElement('div');
  const rows = tableRows(file, threads, placed, draft, expandKey, gaps);
  flushSync(() => createRoot(host).render(<DiffTable file={file} rows={rows} threads={threads} draft={draft} version="" />));
  return host.firstElementChild as HTMLTableElement;
}

function NumCell({ value, path, side, fits, cited, sel }: { readonly value: number | undefined; readonly path: string; readonly side: DiffSide; readonly fits: boolean; readonly cited: boolean; readonly sel: string }): ReactNode {
  const pick = value !== undefined && fits;
  const className = 'num' + (pick ? ' pick' : '') + (cited ? ' cited' : '') + sel;
  if (!pick) return <td className={className}>{value ?? ''}</td>;
  // Dragging over these cells is handled for the whole page in selection.ts.
  return <td className={className} data-path={path} data-side={side} title="Comment on this line. Drag or Shift-click to select a range.">{value}</td>;
}

function CodeCell({ line, side, sel }: { readonly line: DiffLine; readonly side: '' | 'add' | 'del'; readonly sel: string }): ReactNode {
  return <td className={'code' + (side ? ' ' + side : '') + sel} data-line={line.kind !== 'del' && line.newLine !== undefined ? line.newLine : undefined}
    ref={(cell: HTMLTableCellElement | null) => { if (cell) cellLines.set(cell, line); }} dangerouslySetInnerHTML={{ __html: line.html }} />;
}

function LineRow({ line, path, single, sel, citedNew, fitOld, fitNew }: { readonly line: DiffLine; readonly path: string; readonly single: boolean; readonly sel: boolean; readonly citedNew: boolean; readonly fitOld: boolean; readonly fitNew: boolean }): ReactNode {
  const first = sel ? ' sel sel-start' : '';
  const rest = sel ? ' sel' : '';
  return <tr className={line.kind}>
    {single ? null : <NumCell value={line.oldLine} path={path} side="old" fits={fitOld} cited={false} sel={first} />}
    <NumCell value={line.newLine} path={path} side="new" fits={fitNew} cited={citedNew} sel={single ? first : rest} />
    <CodeCell line={line} side="" sel={rest} />
  </tr>;
}

function PairRow({ left, right, path, sel, citedNew, fitOld, fitNew }: { readonly left: DiffLine | undefined; readonly right: DiffLine | undefined; readonly path: string; readonly sel: Sel; readonly citedNew: boolean; readonly fitOld: boolean; readonly fitNew: boolean }): ReactNode {
  const same = left === right;
  return <tr>
    {left ? <><NumCell value={left.oldLine} path={path} side="old" fits={fitOld} cited={false} sel={sel.old ? ' sel sel-start' : ''} /><CodeCell line={left} side={same ? '' : 'del'} sel={sel.old ? ' sel' : ''} /></>
      : <><td className={'num empty' + (sel.old ? ' sel sel-start' : '')} /><td className={'code empty' + (sel.old ? ' sel' : '')} /></>}
    {right ? <><NumCell value={right.newLine} path={path} side="new" fits={fitNew} cited={citedNew} sel={sel.new ? ' sel sel-start' : ''} /><CodeCell line={right} side={same ? '' : 'add'} sel={sel.new ? ' sel' : ''} /></>
      : <><td className={'num empty' + (sel.new ? ' sel sel-start' : '')} /><td className={'code empty' + (sel.new ? ' sel' : '')} /></>}
  </tr>;
}
