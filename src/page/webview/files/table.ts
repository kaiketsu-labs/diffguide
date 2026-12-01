/** Where a diff's lines sit between hunks, which context lines are shown, and jumping to a thread. The table itself is in DiffTable.tsx. */
import type { DiffHunk, DiffLine, FileDiff } from '../../../core/unifiedDiff.js';
import { renderConversation } from '../conversation/timeline.js';
import { setView } from '../render.js';
import { collapsed, guided, prefs, received, save, ui } from '../state.js';
import { inFiles } from '../threads/model.js';
import { threadOpen } from '../threads/threadBox.js';
import { post } from '../transport.js';
import type { Thread } from '../types.js';
import { loadContext } from './marks.js';
import { folderOf, openFolders } from './nav.js';
import { drawPendingDiffs, renderFiles } from './render.js';

/** Unchanged new-side lines between hunks; `offset` maps them to old-side lines. */
interface Gap { readonly from: number; readonly to: number; readonly offset: number; readonly last?: true }
interface Shown { readonly top: number; readonly bottom: number }
type Row = readonly (DiffLine | undefined)[];
export const openReads = new Set<string>();
export const contextLines = new Map<string, readonly string[]>();
export const expanded = new Map<string, Map<number, Shown>>();

export function jump(thread: Thread): void {
  if (thread.scope === 'pullRequest') {
    if (prefs.view !== 'overview') setView('overview');
    ui.conversationAll = true;
    if (prefs.conversationFolded) { prefs.conversationFolded = false; save(); }
    threadOpen.set(thread.id, true);
    if (received.current) renderConversation(received.current, true);
    document.getElementById('thread-' + thread.id)?.scrollIntoView({ block: 'center' });
    return;
  }
  if (!received.files?.some((file) => file.path === thread.path)) {
    post({ action: thread.source === 'github' ? 'github' : 'thread', id: thread.id });
    return;
  }
  if (!inFiles(thread)) { if (!guided()) setView('code', 'guide'); } else if (prefs.view === 'overview' || (guided() && !document.getElementById('thread-' + thread.id))) setView('code', 'files');
  if (collapsed.get(thread.path) || folderOf(thread.path).some((folder) => collapsed.get('folder:' + folder))) {
    collapsed.set(thread.path, false);
    openFolders(thread.path);
    save();
    renderFiles();
  }
  drawPendingDiffs();
  const target = document.getElementById('thread-' + thread.id) as HTMLDetailsElement | null;
  if (!target) return;
  const outer = target.parentElement?.closest<HTMLDetailsElement>('details.thread');
  if (outer) { outer.open = true; threadOpen.set(outer.id.slice('thread-'.length), true); }
  target.open = true;
  threadOpen.set(thread.id, true);
  target.scrollIntoView({ block: 'center' });
}

/** Hunk lines side by side: removed lines next to the added lines that replace them. */
export function pairs(hunk: DiffHunk): Row[] {
  const out: Row[] = [];
  let dels: DiffLine[] = [];
  let adds: DiffLine[] = [];
  const flush = (): void => {
    for (let index = 0; index < Math.max(dels.length, adds.length); index++) out.push([dels[index], adds[index]]);
    dels = [];
    adds = [];
  };
  for (const line of hunk.lines) {
    if (line.kind === 'del') dels.push(line);
    else if (line.kind === 'add') adds.push(line);
    else { flush(); out.push([line, line]); }
  }
  flush();
  return out;
}

export function hunkRange(hunk: DiffHunk): { oldBefore: number; newBefore: number; oldEnd: number; newEnd: number } | undefined {
  const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/u.exec(hunk.header);
  if (!match) return undefined;
  const oldStart = Number(match[1]);
  const oldCount = match[2] === undefined ? 1 : Number(match[2]);
  const newStart = Number(match[3]);
  const newCount = match[4] === undefined ? 1 : Number(match[4]);
  return {
    oldBefore: oldCount ? oldStart - 1 : oldStart, newBefore: newCount ? newStart - 1 : newStart,
    oldEnd: oldCount ? oldStart + oldCount - 1 : oldStart, newEnd: newCount ? newStart + newCount - 1 : newStart,
  };
}

/** Unchanged lines around each hunk, as new-side line ranges; the last one runs to the end of the file. */
export function gapsOf(file: FileDiff): Gap[] {
  const lines = contextLines.get(file.path);
  const out: Gap[] = [];
  let newEnd = 0;
  let oldEnd = 0;
  for (const hunk of file.hunks) {
    const span = hunkRange(hunk);
    if (!span) return [];
    out.push({ from: newEnd + 1, to: span.newBefore, offset: span.oldBefore - span.newBefore });
    newEnd = span.newEnd;
    oldEnd = span.oldEnd;
  }
  out.push({ from: newEnd + 1, to: lines ? lines.length : Infinity, offset: oldEnd - newEnd, last: true });
  return out;
}

export function expansion(path: string, index: number): Shown {
  return expanded.get(path)?.get(index) ?? { top: 0, bottom: 0 };
}

export function expand(file: FileDiff, key: string, index: number, top: number, bottom: number): void {
  const shown = expansion(key, index);
  const byFile = expanded.get(key) ?? new Map<number, Shown>();
  expanded.set(key, byFile);
  byFile.set(index, { top: shown.top + top, bottom: shown.bottom + bottom });
  loadContext(file);
  renderFiles([file.path]);
}
