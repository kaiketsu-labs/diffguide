/** Draws file boxes and keeps the scroll position across redraws. */
import { type FileFolder, fileTree, treeOrder } from '../../../core/fileTree.js';
import type { FileDiff } from '../../../core/unifiedDiff.js';
import { icons } from '../../icons.js';
import { $, el, iconButton, titled } from '../dom.js';
import { renderGuide } from '../guide/render.js';
import { rangeLabel, renderRangeControls } from '../range.js';
import { showCodeTab } from '../render.js';
import { collapsed, guided, prefs, previewing, received, save, ui } from '../state.js';
import { fileComposerBox } from '../threads/composer.js';
import { allThreads, inFiles, standalone } from '../threads/model.js';
import { threadBox } from '../threads/threadBox.js';
import type { Thread } from '../types.js';
import { filteredFiles } from './filters.js';
import { type FileEntry, boxOf, closeFilesView, drawTables, drawsTable, filesMounted, showFiles, updateFiles, waitingPaths } from './FilesView.js';
import { fileKey } from './marks.js';
import { folderOf, markCurrentNavFile, openedFiles, renderFileNav, updateFolderProgress } from './nav.js';
import { frameMessage, frameTops, layoutMargin, previewKind, previewOnly } from './preview.js';

const fileKeys = new Map<string, string>();
/** Tells a redraw's entries apart, so a box redraws when its entry is new. */
let generation = 0;
let drawCount = 0;
/** Diffs still to draw wait in FilesView in page order; a full redraw of a large PR draws them over the next frames instead of in one long task. */
let drawing = false;
/** A full redraw draws diffs at once for this long, which covers a typical PR, and leaves the rest to later frames. */
const firstDrawMs = 8;
/** Work per later frame. */
const frameDrawMs = 10;

/** Draw every diff still waiting, for code that looks up a thread, a draft or a line right away. */
export function drawPendingDiffs(): void {
  drawTables([...waitingPaths()]);
}

function drawOverFrames(): void {
  if (drawing || !waitingPaths().size) return;
  drawing = true;
  requestAnimationFrame(() => {
    drawing = false;
    const start = performance.now();
    // The reader may have scrolled or jumped to a file that still waits.
    drawDiffsOnScreen();
    for (const path of [...waitingPaths()]) {
      if (performance.now() - start >= frameDrawMs) break;
      drawTables([path]);
    }
    drawOverFrames();
  });
}

/** Draw the waiting diffs that are on screen now, so the reader never sees an empty box. */
function drawDiffsOnScreen(): void {
  // All positions are read before any diff is drawn, since each draw would make the next read lay out the page again.
  const onScreen: string[] = [];
  for (const path of waitingPaths()) {
    const rect = boxOf(path)?.getBoundingClientRect();
    if (!rect) continue;
    if (rect.top >= window.innerHeight) break;
    if (rect.bottom > 0) onScreen.push(path);
  }
  drawTables(onScreen);
}

/** Redraw the file list; given paths, or 'state' for files whose state changed, redraw only those boxes when the rest are on the page. */
export function renderFiles(only?: readonly (string | undefined)[] | 'state'): void {
  const tab = prefs.view === 'overview' ? 'conversation' : guided() ? 'guide' : 'files';
  for (const name of ['guide', 'files', 'conversation'] as const) $('tab-' + name).setAttribute('aria-selected', String(tab === name));
  $('panel-overview').hidden = prefs.view !== 'overview';
  $('panel-files').hidden = prefs.view === 'overview';
  $('diff-controls').hidden = prefs.view === 'overview';
  showCodeTab();
  renderRangeControls();
  if (!received.files || prefs.view === 'overview') return;
  if (ui.focusThread !== undefined) {
    const id = ui.focusThread;
    ui.focusThread = undefined;
    requestAnimationFrame(() => { drawPendingDiffs(); document.getElementById('thread-' + id)?.querySelector('summary')?.focus({ preventScroll: true }); });
  }
  if (guided() && received.current?.analysis.result) { closeFilesView(); keepView(() => renderGuide(only)); return; }
  const opened = filteredFiles(openedFiles());
  const changes = received.files.filter((file) => file.change !== 'unchanged');
  const shownChanges = filteredFiles(changes);
  const shownFiles = [...shownChanges, ...opened];
  const container = $('files');
  const threadsByFile = new Map<string, Thread[]>();
  for (const thread of allThreads().filter(inFiles)) {
    const list = threadsByFile.get(thread.path) ?? [];
    threadsByFile.set(thread.path, list);
    list.push(thread);
  }
  const tree = fileTree(shownChanges);
  renderFileNav(shownChanges, opened, threadsByFile);
  const visible = !prefs.folders ? shownFiles : shownFiles.filter((file) => !folderOf(file.path).some((folder) => collapsed.get('folder:' + folder) === true));
  const boxes = new Map([...container.querySelectorAll<HTMLElement>('.file[data-path]')].map((node) => [node.dataset.path, node]));
  const threadsOf = (path: string): Thread[] => threadsByFile.get(path) ?? [];
  const changed = only === 'state' ? visible.map((file) => file.path).filter((path) => fileKeys.get(path) !== fileKey(path, threadsOf(path))) : only;
  const targets = changed && filesMounted() && boxes.size === visible.length ? [...new Set(changed.filter((path): path is string => path !== undefined))] : undefined;
  const started = performance.now();
  const entry = (file: FileDiff): FileEntry => {
    fileKeys.set(file.path, fileKey(file.path, threadsOf(file.path)));
    return { file, threads: threadsOf(file.path), version: generation + ':' + ++drawCount };
  };
  const redrawn = targets?.every((path) => boxes.has(path)) ? targets.flatMap((path) => boxes.get(path) ?? []) : undefined;
  keepView(() => {
    if (redrawn && targets) {
      updateFiles(targets.flatMap((path) => {
        const file = shownFiles.find((item) => item.path === path);
        return file ? [entry(file)] : [];
      }));
    } else {
      generation += 1;
      fileKeys.clear();
      const pageOrder: FileDiff[] = [];
      const walk = (folder: FileFolder<FileDiff>): void => {
        for (const child of folder.folders) if (collapsed.get('folder:' + child.path) !== true) walk(child);
        pageOrder.push(...folder.files);
      };
      if (prefs.folders) walk(tree);
      else pageOrder.push(...treeOrder(tree));
      pageOrder.push(...opened);
      const empty = shownFiles.length ? undefined : changes.length || openedFiles().length ? 'No files match the filter.' : received.current?.localMode ? 'No uncommitted changes. Pick a file in the Local view to review it.' : received.diffRange.kind === 'all' ? 'No changes against the base branch.' : 'No changes in ' + rangeLabel(received.diffRange) + '.';
      showFiles(container, { generation, intro: guided(), empty, tree: prefs.folders ? tree : undefined, flat: prefs.folders ? [] : treeOrder(tree), opened },
        new Map(shownFiles.map((file) => [file.path, entry(file)])), pageOrder.filter(drawsTable).map((file) => file.path));
      for (const path of [...waitingPaths()]) {
        if (performance.now() - started >= firstDrawMs) break;
        drawTables([path]);
      }
    }
    if (prefs.folders) updateFolderProgress(tree);
    for (const frame of container.querySelectorAll<HTMLIFrameElement>('iframe.html-preview')) layoutMargin(frame, frameTops.get(frame.dataset.path ?? '') ?? {});
  }, container, redrawn);
  drawDiffsOnScreen();
  drawOverFrames();
  markCurrentNavFile();
}

/** Holds live HTML preview frames while their file box is rebuilt; `moveBefore` keeps a frame's page loaded where `append` would reload it. */
export const frameParking = el('div');

function parkFrames(scopes: readonly HTMLElement[]): HTMLIFrameElement[] {
  if (typeof frameParking.moveBefore !== 'function') return [];
  const frames = scopes.flatMap((scope) => [...scope.querySelectorAll<HTMLIFrameElement>('iframe.html-preview')]);
  for (const frame of frames) frameParking.moveBefore(frame, null);
  return frames;
}

/** Put each parked frame in place of the new frame for the same file and source, then drop the frames nothing took back. */
function restoreFrames(container: HTMLElement, parked: readonly HTMLIFrameElement[]): void {
  for (const fresh of container.querySelectorAll<HTMLIFrameElement>('iframe.html-preview')) {
    const live = parked.find((frame) => frame.parentElement === frameParking && frame.dataset.path === fresh.dataset.path && frame.srcdoc === fresh.srcdoc);
    if (!live || !fresh.parentElement) continue;
    fresh.parentElement.moveBefore(live, fresh);
    fresh.remove();
    frameMessage(live, { lrReady: true });
  }
  frameParking.replaceChildren();
}

/** Diffs by path and their count among diffs of that path, since the guide can show a file twice. */
function diffsByKey(container: HTMLElement): Map<string, HTMLElement> {
  const diffs = new Map<string, HTMLElement>();
  for (const diff of container.querySelectorAll<HTMLElement>('.file[data-path]>.diff')) {
    const path = (diff.parentElement as HTMLElement).dataset.path ?? '';
    let count = 0;
    while (diffs.has(path + '\0' + count)) count++;
    diffs.set(path + '\0' + count, diff);
  }
  return diffs;
}

function diffSizes(container: HTMLElement): Map<string, { readonly diff: HTMLElement; readonly height: number }> {
  return new Map([...diffsByKey(container)].map(([key, diff]) => [key, { diff, height: diff.getBoundingClientRect().height }]));
}

/**
 * Give each new diff the height its predecessor had. Off screen, `content-visibility` sizes a new diff from its line count, which leaves out its threads,
 * so the page would shrink and the browser would move the reader when it grows back.
 */
function keepDiffSizes(container: HTMLElement, sizes: ReadonlyMap<string, { readonly diff: HTMLElement; readonly height: number }>): void {
  for (const [key, diff] of diffsByKey(container)) {
    const old = sizes.get(key);
    if (old && old.diff !== diff && old.height > 0) diff.style.containIntrinsicSize = 'auto ' + old.height + 'px';
  }
}

/**
 * Redraw the file list, or `container`, without losing the scroll position, a preview's own scroll position, the draft being typed or a loaded HTML preview.
 * `redrawn` names the boxes `draw` replaces; frames elsewhere stay where they are.
 */
export function keepView(draw: () => void, container = $('files'), redrawn: readonly HTMLElement[] = [container]): void {
  const scroll = window.scrollY;
  const active = document.activeElement;
  const focus = active instanceof HTMLTextAreaElement && active.dataset.draft ? { key: active.dataset.draft, start: active.selectionStart, end: active.selectionEnd } : undefined;
  const frames = parkFrames(redrawn);
  const scrolls = new Map([...container.querySelectorAll<HTMLElement>('[data-scroll-key]')].map((node) => [node.dataset.scrollKey, node.scrollTop]));
  const sizes = diffSizes(container);
  draw();
  keepDiffSizes(container, sizes);
  restoreFrames(container, frames);
  for (const node of container.querySelectorAll<HTMLElement>('[data-scroll-key]')) node.scrollTop = scrolls.get(node.dataset.scrollKey) ?? 0;
  // The draft may sit in a diff that is not drawn yet.
  const draft = (key: string): HTMLTextAreaElement | null => {
    const selector = '[data-draft="' + CSS.escape(key) + '"]';
    const found = container.querySelector<HTMLTextAreaElement>(selector);
    if (found || !waitingPaths().size) return found;
    drawPendingDiffs();
    return container.querySelector<HTMLTextAreaElement>(selector);
  };
  if (focus) {
    const area = draft(focus.key);
    if (area) { area.focus({ preventScroll: true }); area.setSelectionRange(focus.start, focus.end); }
  }
  window.scrollTo(0, scroll);
  if (ui.focusNext) {
    const area = draft(ui.focusNext);
    ui.focusNext = undefined;
    area?.focus();
  }
}

/** A file header's text actions, which show while the pointer or focus is in the header and take no room before. A click on the empty room beside them folds the file. */
export function headActions(toggle: () => void, ...actions: HTMLButtonElement[]): HTMLElement {
  const row = el('span', 'head-actions');
  const inner = el('span');
  for (const each of actions) each.classList.add('quiet', 'small');
  inner.append(...actions);
  row.append(inner);
  row.addEventListener('click', (event) => { if (event.target === row) toggle(); });
  return row;
}

/** A text action of a file header; `tip` says more than the label. */
export function textAction(svg: string, label: string, tip: string, onClick: () => void): HTMLButtonElement {
  return titled(iconButton(svg, label, onClick), tip);
}

/** Preview, or Diff while previewing, for a file that can be previewed and still has a readable diff. */
export function previewSwitch(file: FileDiff, showPreview: boolean): HTMLButtonElement {
  const toggle = textAction(showPreview ? icons.file : icons.show, showPreview ? 'Diff' : 'Preview', showPreview ? 'Show the changes' : 'Show the file as it renders', () => {
    if (showPreview) previewing.delete(file.path);
    else previewing.add(file.path);
    save();
    renderFiles([file.path]);
  });
  toggle.hidden = previewKind(file) === undefined || previewOnly(file);
  return toggle;
}

/** Diffs GitHub does not render until asked. */
export function isLarge(file: FileDiff): boolean {
  return file.additions + file.deletions > 1500;
}

/** Threads about the whole file, and its new-comment box when `withComposer`, above the diff; marks those threads placed. */
export function wholeFileBlock(path: string, threads: readonly Thread[], placed: Set<string>, withComposer: boolean): HTMLElement | undefined {
  const own = threads.filter((thread) => thread.scope === 'file' && standalone(thread) && !placed.has(thread.id));
  const draft = withComposer && prefs.fileComposer?.path === path ? prefs.fileComposer : undefined;
  if (!own.length && !draft) return undefined;
  for (const thread of own) placed.add(thread.id);
  const block = el('div', 'file-threads');
  block.append(...own.map(threadBox), ...draft ? [fileComposerBox(draft)] : []);
  return block;
}
