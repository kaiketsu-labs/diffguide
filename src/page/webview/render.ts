/** Renders the whole page from the extension's state, and switches tabs. */
import { buildGuide } from '../../core/prAnalysis.js';
import type { OverviewState } from '../protocol.js';
import { renderConversation } from './conversation/timeline.js';
import { $, el, setPublishIcon } from './dom.js';
import { openSearch, showListToggle } from './files/filters.js';
import { drawPendingDiffs, renderFiles } from './files/render.js';
import { guideState } from './guide/model.js';
import { updateHeader } from './header/Header.js';
import { notifyHeader } from './header/store.js';
import { closeMenu, isMenuOpen } from './Menu.js';
import { renderRangeControls, requestFiles, sameRange } from './range.js';
import { pendingCount } from './review/finish.js';
import { showReview } from './review/review.js';
import { collapsed, guided, hostIcon, prefs, received, save, ui } from './state.js';
import { noteWorking, setBusy, showNotice } from './status.js';
import { renderNavThreads, renderPendingList } from './threads/list.js';
import { archiving } from './threads/model.js';
import { renderBatch } from './threads/suggestions.js';
import type { Order, View } from './types.js';

let guideStamp = '';

const shortcuts = 'j / k next or previous file · n / p next or previous comment · v toggle Viewed · t filter files · ? this list';

/** j/k move between files, n/p between comments, v ticks Viewed on the file at the top, t filters files. */
export function onShortcut(event: KeyboardEvent): void {
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  const target = event.target;
  if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement || (target instanceof HTMLElement && target.isContentEditable)) return;
  const top = $('files-bar').getBoundingClientRect().bottom + 4;
  const step = (selector: string, forward: boolean): void => {
    const nodes = [...document.querySelectorAll<HTMLElement>(selector)];
    const index = nodes.findIndex((node) => node.getBoundingClientRect().top > top + 1);
    const next = forward ? nodes[index < 0 ? nodes.length : index] : nodes[(index < 0 ? nodes.length : index) - 2];
    const fallback = forward ? undefined : nodes[0];
    (next ?? fallback)?.scrollIntoView({ block: 'start' });
  };
  if (event.key === 'j' || event.key === 'k') step('#files .file', event.key === 'j');
  else if (event.key === 'n' || event.key === 'p') {
    drawPendingDiffs();
    const nodes = [...document.querySelectorAll<HTMLElement>('#files details.thread')];
    const middle = window.innerHeight / 2;
    const index = nodes.findIndex((node) => node.getBoundingClientRect().top > middle + 1);
    const next = event.key === 'n' ? nodes[index < 0 ? nodes.length : index] : nodes[(index < 0 ? nodes.length : index) - 2] ?? nodes[0];
    next?.scrollIntoView({ block: 'center' });
  } else if (event.key === 'v') {
    const box = [...document.querySelectorAll<HTMLElement>('#files .file')].find((node) => node.getBoundingClientRect().bottom > top);
    box?.querySelector<HTMLInputElement>('label.viewed input')?.click();
  } else if (event.key === 't') { event.preventDefault(); openSearch(); }
  else if (event.key === '?') showNotice({ text: shortcuts });
  else return;
}

export function render(state: OverviewState): void {
  noteWorking(received.current, state);
  if (isMenuOpen('push-menu') && (received.current?.details?.canEdit !== state.details?.canEdit || received.current?.unpushed?.length !== state.unpushed?.length)) closeMenu('push-menu');
  if (isMenuOpen('page-menu-button') && (received.current?.claude.link === undefined) !== (state.claude.link === undefined)) closeMenu('page-menu-button');
  const baseChangeable = (shown: OverviewState | undefined): boolean => shown?.details?.canEdit === true && shown.details.open;
  if (received.current && JSON.stringify([received.current.headBranch, received.current.baseBranch, baseChangeable(received.current)]) !== JSON.stringify([state.headBranch, state.baseBranch, baseChangeable(state)])) closeMenu('change-base');
  received.current = state;
  setPublishIcon(hostIcon());
  for (const thread of state.threads) if (archiving.get(thread.id) === (thread.archived === true)) archiving.delete(thread.id);
  renderConversation(state);
  renderRangeControls();
  renderBatch();
  if (prefs.wantedRange !== undefined && (state.conversation || state.conversationError)) {
    const next = prefs.wantedRange;
    prefs.wantedRange = undefined;
    if (state.conversation && !sameRange(next, received.diffRange)) requestFiles(next, prefs.whitespace);
  }
  const reviewed = $('reviewed');
  reviewed.replaceChildren();
  if (state.reviewed) {
    const wrap = el('div', 'bar');
    const fill = el('span');
    fill.style.width = (state.reviewed.total ? 100 * state.reviewed.done / state.reviewed.total : 0) + '%';
    wrap.append(fill);
    // The count holds the width of the total's digits, so ticking Viewed never shifts the controls beside it.
    const done = el('span', 'done', String(state.reviewed.done));
    done.style.minWidth = String(state.reviewed.total).length + 'ch';
    const text = el('span');
    text.append(done, ' of ' + state.reviewed.total + ' viewed');
    reviewed.append(wrap, text);
  } else if (state.reviewedPending) {
    const bar = el('span', 'skeleton');
    bar.style.width = '160px';
    reviewed.append(bar);
  }
  ui.author = !state.details || state.details.viewerIsAuthor;
  updateHeader(state);
  if (!state.unpushed?.length) closeMenu('push-menu');
  renderNavThreads();
  setBusy(ui.busy);
  renderPendingList(pendingCount() !== undefined);
  const next = new Set(state.viewed);
  for (const path of next) if (!received.viewed.has(path)) collapsed.set(path, true);
  for (const path of received.viewed) if (!next.has(path)) collapsed.set(path, false);
  received.viewed = next;
  save();
  received.readRanges = state.read;
  const { analysis } = state;
  showReview();
  const stamp = JSON.stringify([analysis.result?.createdAt, analysis.stale, analysis.behind, analysis.result ? analysis.stale && analysis.running : [analysis.running, analysis.error]]);
  if (stamp !== guideStamp) {
    guideStamp = stamp;
    received.guide = undefined;
    if (guided()) { renderFiles(); return; }
  }
  const localPaths = Object.keys(state.local ?? {}).sort().join('\0');
  if (localPaths !== shownLocalPaths) {
    shownLocalPaths = localPaths;
    if (prefs.folders && prefs.view === 'code' && !guided()) { renderFiles(); return; }
  }
  renderFiles('state');
}

/** Paths with local work at the last full draw, so folder marks redraw when the set changes. */
let shownLocalPaths = '';

/** Switch to Conversation, or to the Guide or Files tab (`order`), keeping the tab bar where it is when the page is scrolled past the header. */
export function setView(next: View, order: Order = prefs.order): void {
  prefs.view = next;
  prefs.order = order;
  closeMenu();
  if (guided() && (received.diffRange.kind !== 'all' || prefs.whitespace)) requestFiles({ kind: 'all' }, false);
  save();
  renderFiles();
  renderNavThreads();
  const bar = $('files-bar');
  const panelTop = (next === 'overview' ? $('panel-overview') : $('panel-files')).getBoundingClientRect().top + window.scrollY - bar.offsetHeight;
  if (window.scrollY > panelTop) window.scrollTo(0, panelTop);
}

/** The count of changed files the header showed last, so it draws again only when it changes. */
let shownChanged: number | undefined;

/** The Files tab's count of changed files (and the local header's), and the Guide tab, which moves while Claude builds the guide and warns when it is out of date. */
export function showCodeTab(): void {
  const analysis = received.current?.analysis;
  $('tab-guide').classList.toggle('busy', analysis?.running === true);
  $('guide-stale').hidden = analysis?.running === true || analysis?.result === undefined || !analysis.stale;
  if (analysis?.result && received.files) received.guide ??= buildGuide(analysis.result, received.files);
  const chapters = analysis?.result && received.guide ? received.guide.filter((group) => group.severity !== 'unclassified').flatMap((group) => group.steps).length : 0;
  $('guide-count').textContent = chapters ? String(chapters) : '';
  const changed = received.files?.filter((file) => file.change !== 'unchanged').length;
  $('files-count').textContent = changed === undefined ? '' : String(changed);
  if (received.current?.localMode && changed !== shownChanged) { shownChanged = changed; notifyHeader(); }
  $('nav-tools').classList.toggle('off-view', guided() && analysis?.result !== undefined);
  showListToggle();
}

/** Show the guided layout with a step's chapter open, scrolled to it. */
export function revealStep(key: string): void {
  prefs.view = 'code';
  prefs.order = 'guide';
  collapsed.set(guideState('step', key), false);
  save();
  renderFiles();
  document.querySelector('.step-wrap[data-key="' + CSS.escape(key) + '"]')?.scrollIntoView({ block: 'start' });
}

/** Show the guided layout scrolled to a section's first chapter. */
export function revealGroup(key: string): void {
  prefs.view = 'code';
  prefs.order = 'guide';
  save();
  renderFiles();
  document.querySelector('[data-group="' + CSS.escape(key) + '"]')?.scrollIntoView({ block: 'start' });
}
