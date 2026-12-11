/** File filters and the view menu. */
import type { FileDiff } from '../../../core/unifiedDiff.js';
import { icons } from '../../icons.js';
import type { DiffSide } from '../../protocol.js';
import { $, el, icon, setTip } from '../dom.js';
import { guideState } from '../guide/model.js';
import { closeMenu, type MenuEntry, openMenu } from '../Menu.js';
import { requestFiles } from '../range.js';
import { collapsed, guided, hiddenTypes, prefs, received, save } from '../state.js';
import { renderNavThreads } from '../threads/list.js';
import { allThreads, isArchived } from '../threads/model.js';
import { threadOpen } from '../threads/threadBox.js';
import { openFolders } from './nav.js';
import { drawPendingDiffs, renderFiles } from './render.js';

/** Whether lines on `side` can take comments, read marks and threads in the shown range. */
export function linesFit(side: DiffSide): boolean {
  return received.atHead && (side === 'new' || received.diffRange.kind === 'all');
}

export function fileType(path: string): string {
  const name = path.split('/').at(-1) ?? path;
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot) : 'No extension';
}

/** Files the filter box, the type menu and Hide viewed leave on the page. */
export function filteredFiles(list: readonly FileDiff[]): readonly FileDiff[] {
  const query = prefs.fileFilter.trim().toLowerCase();
  return list.filter((file) => (!query || file.path.toLowerCase().includes(query) || (file.oldPath?.toLowerCase().includes(query) ?? false))
    && !hiddenTypes.has(fileType(file.path)) && !(prefs.hideViewed && received.viewed.has(file.path)));
}

export function filtersOn(): boolean {
  return prefs.fileFilter.trim() !== '' || hiddenTypes.size > 0 || prefs.hideViewed;
}

export function applyFilters(): void {
  save();
  renderFiles();
  renderNavThreads();
  $('filter-menu').setAttribute('aria-pressed', String(filtersOn()));
  $('filter-clear').hidden = prefs.fileFilter === '';
  showListToggle();
}

/** Focus the file filter. */
export function openSearch(): void {
  $('file-filter').focus();
}

/** Whether the guide's chapters stand in for the file list. */
function chaptersShown(): boolean {
  return guided() && received.current?.analysis.result !== undefined;
}

/** Show or hide the file list; the View button shows a dot while a hidden list still filters the files. */
export function showListToggle(): void {
  for (const id of ['files-layout', 'code-bar']) $(id).classList.toggle('list-hidden', prefs.listHidden || chaptersShown());
  const toggle = $('nav-toggle');
  toggle.hidden = chaptersShown();
  setTip(toggle, prefs.listHidden ? 'Show file list' : 'Hide file list');
  toggle.setAttribute('aria-expanded', String(!prefs.listHidden));
  toggle.classList.toggle('filtered', prefs.listHidden && prefs.view === 'code' && !guided() && filtersOn());
}

export function openFilterMenu(): void {
  openMenu({ trigger: 'filter-menu', entries: filterEntries });
}

function filterEntries(): MenuEntry[] {
  const types = [...new Set((received.files ?? []).map((file) => fileType(file.path)))].sort();
  const archived = (received.current?.threads ?? []).filter(isArchived).length;
  return [
    ...types.map((type): MenuEntry => ({ kind: 'check', label: [type, el('span', 'muted', String((received.files ?? []).filter((file) => fileType(file.path) === type).length))], checked: !hiddenTypes.has(type),
      change: (on) => { if (on) hiddenTypes.delete(type); else hiddenTypes.add(type); applyFilters(); } })),
    { kind: 'check', label: ['Hide viewed files'], checked: prefs.hideViewed, change: (on) => { prefs.hideViewed = on; applyFilters(); } },
    { kind: 'check', label: ['Show archived threads', el('span', 'muted', String(archived))], checked: prefs.showArchived, change: (on) => { prefs.showArchived = on; save(); renderFiles(); renderNavThreads(); } },
    { kind: 'button', label: [icon(icons.close), 'Clear filters'], className: 'small', wrap: 'menu-foot', disabled: !filtersOn(), run: clearFilters },
  ];
}

/** Whether every file, or every guide step, is collapsed, so the fold button expands them. */
export function allFolded(): boolean {
  const keys = guided() ? (received.guide ?? []).flatMap((group) => group.steps.map((step) => guideState('step', step.key))) : (received.files ?? []).map((file) => file.path);
  return keys.length > 0 && keys.every((key) => collapsed.get(key) === true);
}

/** Fold every file, or every guide step; expand them all when they already are. */
function foldAll(): void {
  const value = !allFolded();
  if (guided()) {
    for (const group of received.guide ?? []) {
      if (!value) collapsed.set(guideState('group', group.key), false);
      for (const step of group.steps) collapsed.set(guideState('step', step.key), value);
    }
  } else {
    for (const file of received.files ?? []) {
      collapsed.set(file.path, value);
      if (!value) openFolders(file.path);
    }
  }
  save();
  renderFiles();
}

/** The Unified and Split choice, a segmented row; it keeps the menu open and redraws the diffs. */
function layoutRow(): MenuEntry {
  return { kind: 'segments', label: 'Diff layout', className: 'seg layout-seg', choices: (['unified', 'split'] as const).map((name) => ({
    label: name === 'unified' ? 'Unified' : 'Split', checked: prefs.layout === name, pick: () => { prefs.layout = name; save(); renderFiles(); },
  })) };
}

/** Display settings you set once: layout, whitespace, folders and where comments show. */
export function openViewMenu(): void {
  drawPendingDiffs();
  openMenu({ trigger: 'view-menu', entries: viewEntries });
}

function viewEntries(): MenuEntry[] {
  const commentsOpen = document.querySelector('details.thread[open]') !== null;
  const notes = (received.current?.threads ?? []).filter((thread) => thread.origin === 'analysis' && (prefs.showArchived || !isArchived(thread))).length;
  const check = (label: (Node | string)[], checked: boolean, svg: string, change: (on: boolean) => void, close = false): MenuEntry => ({ kind: 'check', label, checked, svg, change, close });
  return [
    layoutRow(),
    ...!guided() ? [check(['Hide whitespace changes'], prefs.whitespace, icons.whitespace, (on) => { requestFiles(received.diffRange, on); }, true)] : [],
    ...!guided() ? [check(['Group files by folder'], prefs.folders, icons.tree, (on) => { prefs.folders = on; save(); renderFiles(); })] : [],
    ...!guided() ? [check(['All files', el('span', 'muted', 'Show unchanged files too')], prefs.allFiles, icons.file, (on) => { prefs.allFiles = on; save(); renderFiles(); })] : [],
    ...!guided() ? [{ kind: 'check', label: ['Show guide comments', el('span', 'muted', String(notes))], checked: prefs.guideInFiles, svg: icons.guide, className: 'agent-icon', change: (on: boolean) => { prefs.guideInFiles = on; save(); renderFiles(); renderNavThreads(); } } as const] : [],
    ...!chaptersShown() ? [check(['File list'], !prefs.listHidden, icons.fileList, (on) => { prefs.listHidden = !on; save(); showListToggle(); })] : [],
    check([guided() ? 'Collapse all steps' : 'Collapse all files'], allFolded(), icons.collapseAll, foldAll),
    check(['Collapse all comments'], !commentsOpen, icons.comment, (on) => { for (const thread of allThreads()) threadOpen.set(thread.id, !on); renderFiles(); }),
  ];
}

function clearFilters(): void {
  closeMenu('filter-menu');
  prefs.fileFilter = '';
  $<HTMLInputElement>('file-filter').value = '';
  hiddenTypes.clear();
  prefs.hideViewed = false;
  applyFilters();
}
