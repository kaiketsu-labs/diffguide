/** The Guide tab, drawn by React into `#files`: a summary, then each severity group's chapters with the note beside the diff. Diff tables are `DiffTable`, as in the Files tab. */
import { Fragment, type ReactNode, memo, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';
import { type Analysis, type GuideGroup, type GuideStep, noteSegments, type StepSpan } from '../../../core/prAnalysis.js';
import { rangeReadIds } from '../../../core/readLines.js';
import type { FileDiff } from '../../../core/unifiedDiff.js';
import { icons } from '../../icons.js';
import type { DiffSide } from '../../protocol.js';
import { Adopt, IconButton } from '../bridge.js';
import { $, icon } from '../dom.js';
import { DiffTable, tableRows } from '../files/DiffTable.js';
import { FileHeadActions, HeadActions, PathParts, Preview, PreviewAction, mountedView, viewRoot } from '../files/FilesView.js';
import { changeBadge, iconNode, localMark } from '../files/nav.js';
import { mediaNode, previewKind, previewNode, previewOnly } from '../files/preview.js';
import { renderFiles } from '../files/render.js';
import { collapsed, prefs, previewing, received, save } from '../state.js';
import { standalone } from '../threads/model.js';
import { ChapterThread, ThreadBox } from '../threads/threadBox.js';
import { post } from '../transport.js';
import type { Composer, Thread } from '../types.js';
import { setGroupViewed, setStepViewed } from './actions.js';
import { guideState, spanDiff, stepCollapsed, stepViewed } from './model.js';

/** One step's input; a new `version` redraws its box, an unchanged one keeps it as it is. */
export interface StepEntry {
  readonly step: GuideStep;
  /** Set for a chapter: its place among the chapters. */
  readonly where: { readonly number: number; readonly total: number } | undefined;
  readonly part: FileDiff | undefined;
  readonly spans: readonly StepSpan[];
  readonly threads: readonly Thread[];
  readonly note: Thread | undefined;
  readonly hasDraft: boolean;
  readonly trivial: boolean;
  readonly version: string;
}

/** What a full redraw lays out. */
export interface GuideLayout { readonly result: Analysis; readonly groups: readonly GuideGroup[] }

let entries = new Map<string, StepEntry>();
/** Each step box reads its entry from here, and each group head its progress, so a change redraws only what it touches. */
const listeners = new Set<() => void>();
const subscribe = (listener: () => void): (() => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const notify = (): void => { for (const listener of listeners) listener(); };

/** True when the guide is what `#files` shows, with exactly these steps. */
export function guideShows(keys: readonly string[]): boolean {
  return mountedView() === 'guide' && entries.size === keys.length && keys.every((key) => entries.has(key));
}

/** Lay out the whole guide again. */
export function showGuide(container: HTMLElement, layout: GuideLayout, nextEntries: Map<string, StepEntry>): void {
  const root = viewRoot(container, 'guide');
  entries = nextEntries;
  flushSync(() => { root.render(<GuideList layout={layout} />); notify(); });
}

/** Redraw only these steps' boxes. */
export function updateSteps(changed: readonly StepEntry[]): void {
  for (const entry of changed) entries.set(entry.step.key, entry);
  flushSync(notify);
}

function GuideList({ layout }: { readonly layout: GuideLayout }): ReactNode {
  return <>
    <Summary result={layout.result} groups={layout.groups} />
    {layout.groups.map((group) => group.severity === 'unclassified'
      ? <Unplaced key={group.key} group={group} />
      : <Fragment key={group.key}><GroupHead group={group} />{group.steps.map((step) => <StepBox key={step.key} stepKey={step.key} />)}</Fragment>)}
  </>;
}

/** The guide's overview, with Rebuild, or Stop while Claude rebuilds it. */
function Summary({ result, groups }: { readonly result: Analysis; readonly groups: readonly GuideGroup[] }): ReactNode {
  const analysis = received.current?.analysis;
  return <section className="card guide-intro">
    <div className="section-head">
      <h3>What this PR does</h3>
      {analysis?.running ? <>
        <span className="chip agent working">{'Guide · ' + (analysis.step ?? 'Working')}</span>
        <IconButton className="quiet small" svg={icons.stop} label="Stop" onClick={() => post({ action: 'analysis-stop' })} />
      </> : !analysis?.stale ? <IconButton className="quiet small agent-icon" svg={icons.guide} label="Rebuild" onClick={() => { $('error').textContent = ''; post({ action: 'analyze' }); }} /> : null}
    </div>
    {analysis?.stale ? <StaleRow result={result} groups={groups} /> : null}
    {analysis?.error ? <p className="bad">{'Guide failed: ' + analysis.error}</p> : null}
    {result.overview ? <p className="text">{result.overview}</p> : null}
  </section>;
}

/** Warns that the guide was built for an older head, says what that cost, and offers to rebuild it. */
function StaleRow({ result, groups }: { readonly result: Analysis; readonly groups: readonly GuideGroup[] }): ReactNode {
  const behind = received.current?.analysis.behind;
  const placed = groups.filter((group) => group.severity !== 'unclassified').reduce((sum, group) => sum + group.steps.length, 0);
  const lost = result.groups.reduce((sum, group) => sum + group.steps.length, 0) - placed;
  const unplaced = groups.find((group) => group.severity === 'unclassified')?.steps.length ?? 0;
  const facts = [
    'Built for ' + result.head.slice(0, 7) + (behind === undefined ? ', which is no longer in the branch' : ', ' + behind + (behind === 1 ? ' commit' : ' commits') + ' behind'),
    lost > 0 ? lost + (lost === 1 ? ' step no longer matches' : ' steps no longer match') : undefined,
    unplaced > 0 ? unplaced + (unplaced === 1 ? ' change is' : ' changes are') + ' in Not placed by the guide' : undefined,
  ].filter(Boolean).join('. ') + '.';
  const running = received.current?.analysis.running === true;
  return <div className="row range-note stale-guide">
    <Adopt node={icon(icons.warning) as HTMLElement} />
    <span className="gap wait">{facts}</span>
    <IconButton className="agent small" svg={running ? '' : icons.guide} label={running ? 'Rebuilding…' : 'Rebuild guide'} disabled={running} onClick={() => { $('error').textContent = ''; post({ action: 'analyze' }); }} />
  </div>;
}

/** How many of a group's steps are viewed and how many it has; the snapshot is one string so React can compare it. */
function useProgress(group: GuideGroup): { done: number; all: number } {
  const text = useSyncExternalStore(subscribe, () => group.steps.filter(stepViewed).length + '/' + group.steps.length);
  const [done, all] = text.split('/').map(Number);
  return { done: done ?? 0, all: all ?? 0 };
}

/** A slim band above a group's chapters: its theme, how far it is viewed, and one Viewed for all of them. */
function GroupHead({ group }: { readonly group: GuideGroup }): ReactNode {
  const { done, all } = useProgress(group);
  return <div className="guide-group" data-group={group.key}>
    <span className="title">{group.title}</span>
    <span className="muted progress">{done + '/' + all + ' viewed'}</span>
    <label className="viewed" title="Mark every chapter in this section read."><input type="checkbox" checked={done === all} onChange={(event) => { setGroupViewed(group, event.currentTarget.checked); }} />Viewed</label>
  </div>;
}

/** Files the guide does not place: one section with a note, then their diffs one under another. */
function Unplaced({ group }: { readonly group: GuideGroup }): ReactNode {
  const { done, all } = useProgress(group);
  return <section className="chapter unplaced">
    <div className="chapter-side" data-group={group.key}>
      <div className="chapter-meta"><span className="chapter-progress">{done + ' of ' + all + ' viewed'}</span></div>
      <h2 className="chapter-title">Not in a chapter</h2>
      <p className="chapter-prose">Changes the guide does not cover, such as files added since it was built.</p>
    </div>
    <div className="chapter-code">{group.steps.map((step) => <StepBox key={step.key} stepKey={step.key} />)}</div>
  </section>;
}

/** Changed blocks of a chapter that are read, and all of them; a file with no line changes counts as one. */
function chapterBlocks(step: GuideStep): { done: number; all: number } {
  const file = received.files?.find((item) => item.path === step.path);
  if (step.blocks.length === 0 || file === undefined) return { done: stepViewed(step) ? 1 : 0, all: 1 };
  if (stepViewed(step)) return { done: step.blocks.length, all: step.blocks.length };
  return { done: step.blocks.filter((block) => rangeReadIds(file, received.readRanges, block.range) !== undefined).length, all: step.blocks.length };
}

/** `L86-88`, or `L86` for one line. */
function lineLabel(from: number, to: number): string {
  return 'L' + from + (to > from ? '-' + to : '');
}

/** Text with `identifier` spans as code. */
function InlineText({ text }: { readonly text: string }): ReactNode {
  return text.split(/(`[^`]+`)/u).filter(Boolean).map((part, index) => part.length > 2 && part.startsWith('`') && part.endsWith('`') ? <code key={index}>{part.slice(1, -1)}</code> : part);
}

/** A chapter's note, with the phrases that cite lines of the diff beside it linked to them. */
function Prose({ step, part }: { readonly step: GuideStep; readonly part: FileDiff | undefined }): ReactNode {
  return <p className="chapter-prose">{noteSegments(step.note ?? '', step.refs, part).map((segment, index) => segment.ref === undefined
    ? <InlineText key={index} text={segment.text} />
    : <span key={index} className="line-ref" data-from={String(segment.ref.from)} data-to={String(segment.ref.to)}><InlineText text={segment.text} /><sup>{lineLabel(segment.ref.from, segment.ref.to)}</sup></span>)}</p>;
}

/** The chapter's left column: where it sits, its title, its note and Claude's conversation about it. */
function ChapterSide({ entry, where }: { readonly entry: StepEntry; readonly where: { readonly number: number; readonly total: number } }): ReactNode {
  const { step, part, note, version } = entry;
  const { done, all } = chapterBlocks(step);
  return <div className="chapter-side">
    <div className="chapter-meta">
      <span>{String(where.number).padStart(2, '0') + ' / ' + String(where.total).padStart(2, '0')}</span><span>·</span><span className="chapter-progress">{done + ' of ' + all + ' viewed'}</span>
    </div>
    <h2 className="chapter-title">{step.title ?? step.path.split('/').at(-1) ?? step.path}</h2>
    {step.transition ? <p className="chapter-transition">{step.transition}</p> : null}
    {step.note ? <Prose step={step} part={part} /> : null}
    {/* A new version draws the conversation afresh, as the rest of the step's box is. */}
    {note ? <div className="chapter-talk"><ChapterThread key={version} thread={note} /></div> : null}
  </div>;
}

const StepBox = memo(function StepBox({ stepKey }: { readonly stepKey: string }): ReactNode {
  const entry = useSyncExternalStore(subscribe, () => entries.get(stepKey));
  if (!entry) return null;
  const { step, where } = entry;
  const file = received.files?.find((item) => item.path === step.path);
  const box = file ? <StepFile entry={entry} file={file} /> : null;
  return <div className={'step-wrap' + (where ? ' chapter' : '')} data-key={step.key}>
    {where && file ? <><ChapterSide entry={entry} where={where} /><div className="chapter-code">{box}</div></> : box}
  </div>;
});

/** A step's file box: its head, then the lines of the step. */
function StepFile({ entry, file }: { readonly entry: StepEntry; readonly file: FileDiff }): ReactNode {
  const { step, spans, threads, version } = entry;
  const isCollapsed = stepCollapsed(step, entry.trivial);
  const toggle = (): void => { collapsed.set(guideState('step', step.key), !isCollapsed); save(); renderFiles([step.path]); };
  const lines = step.blocks.flatMap((block) => file.hunks[block.hunk]?.lines.slice(block.first, block.last + 1) ?? []);
  const kind = previewKind(file);
  const showPreview = kind !== undefined && (previewing.has(file.path) || previewOnly(file));
  const themeIcon = received.fileIcons?.byPath[file.path];
  const placed = new Set<string>();
  const own = threads.filter((thread) => thread.scope === 'file' && standalone(thread));
  for (const thread of own) placed.add(thread.id);
  let content: ReactNode = null;
  if (showPreview && kind === 'media') content = <Adopt node={mediaNode(file)} />;
  else if (file.binary) content = <div className="note muted">Binary file not shown.</div>;
  else if (showPreview) content = <Preview built={previewNode(file, threads, placed)} />;
  else if (!spans.length) content = <div className="note muted">{file.change === 'renamed' ? 'Renamed without changes.' : 'No content changes.'}</div>;
  else if (!isCollapsed) content = <StepTables entry={entry} file={file} placed={placed} />;
  return <div className={'file step' + (isCollapsed ? ' collapsed' : '')} data-path={step.path}>
    <div className="file-head">
      <span className={isCollapsed ? 'chevron closed' : 'chevron'} onClick={toggle} />
      {themeIcon ? <Adopt node={iconNode(themeIcon)} /> : null}
      <span className="name" title={file.path} onClick={toggle}><PathParts path={file.oldPath ? file.oldPath + ' → ' + file.path : file.path} /></span>
      {changeBadge(file).map((node) => <Adopt key="badge" node={node} />)}
      {localMark(step.path).map((node) => <Adopt key="local" node={node} />)}
      <span className="stats"><span className="stat-add">{'+' + lines.filter((line) => line.kind === 'add').length}</span>{' '}<span className="stat-del">{'−' + lines.filter((line) => line.kind === 'del').length}</span></span>
      <HeadActions toggle={toggle}>
        <PreviewAction file={file} showPreview={showPreview} />
        <FileHeadActions file={file} />
      </HeadActions>
      <label className="viewed" title="Mark this step's changes read. When every change in the file is read, the file is marked Viewed."><input type="checkbox" checked={stepViewed(step)} onChange={(event) => { setStepViewed(step, event.currentTarget.checked); }} />Viewed</label>
    </div>
    {/* A new diff element per version: off screen, only a new one keeps its predecessor's height (keepDiffSizes), a reused one grows and moves the reader. */}
    <div key={version} className="diff">
      {step.fileNote && !(step.note ?? '').includes(step.fileNote) ? <div className="file-note">{step.fileNote}</div> : null}
      {own.length ? <div className="file-threads">{own.map((thread) => <ThreadBox key={thread.source + ':' + thread.id} thread={thread} />)}</div> : null}
      {content}
    </div>
  </div>;
}

/** Folded runs of lines opened by hand or by find-in-page, by step and first line; they stay open across redraws. */
const unfolded = new Set<string>();

interface TablePart { readonly folded: boolean; readonly key: string; readonly count: number; readonly file: FileDiff; readonly rows: ReturnType<typeof tableRows> }

/** A step's lines: runs near its changes as tables, the rest folded but in the page, unless a thread or the draft sits on them. */
function StepTables({ entry, file, placed }: { readonly entry: StepEntry; readonly file: FileDiff; readonly placed: Set<string> }): ReactNode {
  const { step, spans, threads, version } = entry;
  const draft: Composer | null | undefined = entry.hasDraft ? prefs.composer : null;
  const parts: TablePart[] = [];
  let run: StepSpan[] = [];
  const add = (spanList: readonly StepSpan[], key: string, folded: boolean, count: number): void => {
    const slice = spanDiff(file, spanList);
    parts.push({ folded, key, count, file: slice, rows: tableRows(slice, threads, placed, draft, 'step:' + key, false) });
  };
  const flush = (): void => {
    if (run.length) add(run, step.key + ':' + parts.length, false, 0);
    run = [];
  };
  for (const span of spans) {
    const key = step.key + ':' + span.hunk + ':' + span.from;
    if (!span.folded || unfolded.has(key) || holdsComment(file, span, threads, draft)) { run.push(span); continue; }
    flush();
    add([span], key, true, span.to - span.from + 1);
  }
  flush();
  return <>{parts.map((part) => {
    const table = <DiffTable file={part.file} rows={part.rows} threads={threads} draft={draft} version={version} />;
    return part.folded ? <FoldedLines key={part.key} id={part.key} count={part.count}>{table}</FoldedLines> : <Fragment key={part.key}>{table}</Fragment>;
  })}</>;
}

function holdsComment(file: FileDiff, span: StepSpan, threads: readonly Thread[], draft: Composer | null | undefined): boolean {
  const lines = file.hunks[span.hunk]?.lines.slice(span.from, span.to + 1) ?? [];
  const at = (side: DiffSide, line: number): boolean => lines.some((item) => (side === 'new' ? item.newLine : item.oldLine) === line);
  return threads.some((thread) => !thread.outdated && thread.scope !== 'file' && at(thread.side, thread.endLine)) || (draft !== null && draft !== undefined && draft.path === file.path && at(draft.side, draft.end));
}

/** Unchanged lines far from the step's changes: folded with hidden=until-found, so find-in-page still finds and opens them. */
function FoldedLines({ id, count, children }: { readonly id: string; readonly count: number; readonly children: ReactNode }): ReactNode {
  const [open, setOpen] = useState(false);
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const node = body.current;
    const reveal = (): void => { unfolded.add(id); setOpen(true); };
    node?.addEventListener('beforematch', reveal);
    return () => { node?.removeEventListener('beforematch', reveal); };
  }, [id]);
  // React 19 only knows hidden as a boolean, which would hide the lines from find-in-page.
  useLayoutEffect(() => {
    if (open) body.current?.removeAttribute('hidden');
    else body.current?.setAttribute('hidden', 'until-found');
  }, [open]);
  return <div className="folded-lines">
    {open ? null : <IconButton className="fold-lines" svg={icons.unfold} label={count + (count === 1 ? ' unchanged line' : ' unchanged lines')} onClick={() => { unfolded.add(id); setOpen(true); }} />}
    <div ref={body} className="folded-body">{children}</div>
  </div>;
}
