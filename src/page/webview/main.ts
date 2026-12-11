/** Entry of the review page script: wires the page controls and starts the page. */
import { blockBrowserShortcuts } from '../browserShortcuts.js';
import type { ExtensionMessage } from '../protocol.js';
import { renderConversation } from './conversation/timeline.js';
import { setupCodeCopy } from './codeCopy.js';
import { $, closestTo, relativeTime } from './dom.js';
import { applyFilters, filtersOn, openFilterMenu, openViewMenu, showListToggle } from './files/filters.js';
import { markCurrentNavFile, markEndingFiles, showNavWidth } from './files/nav.js';
import { frameMessage } from './files/preview.js';
import { setupCodeRefs } from './files/refs.js';
import { setupChapterLinks } from './guide/links.js';
import { setupFind } from './find.js';
import { frameParking, renderFiles } from './files/render.js';
import { paintDrag, pick, setupSelectionComment } from './files/selection.js';
import { fitPush } from './header/actions.js';
import { watchAgentPanel } from './claude/panel.js';
import { mountHeader } from './header/Header.js';
import { stopAsking } from './menus.js';
import { onExtensionMessage } from './messages.js';
import { closePeek, columnAt, lookupTarget, peeks, probeAt, renderPeek, showLink, showPeekWidth } from './peek.js';
import { fitRange, openRangeMenu } from './range.js';
import { onShortcut, render, setView } from './render.js';
import { initial, prefs, received, save, ui } from './state.js';
import { changePullRequest, clearNotice, elapsed } from './status.js';
import { sendThemeColors } from './theme.js';
import { hideThreadHover, threadHover } from './threads/list.js';
import { batch } from './threads/suggestions.js';
import { post } from './transport.js';

document.addEventListener('mouseup', (event) => {
  if (!ui.drag) return;
  const { path, side, from, to } = ui.drag;
  ui.drag = undefined;
  paintDrag();
  if (from === to) pick(path, side, from, event.shiftKey);
  else {
    pick(path, side, Math.min(from, to), false).end = Math.max(from, to);
    save();
    renderFiles([path]);
  }
});

setupSelectionComment();
setInterval(() => { for (const node of document.querySelectorAll<HTMLTimeElement>('time.when')) node.textContent = relativeTime(node.dateTime); }, 60_000);
frameParking.hidden = true;
document.body.append(frameParking);
threadHover.popover = 'manual';
document.body.append(threadHover);

// A redraw can remove the hovered item without a mouseleave, so the preview also closes on the next pointer move.
document.addEventListener('mouseover', () => {
  if (ui.threadHoverAnchor !== undefined && !ui.threadHoverAnchor.isConnected) hideThreadHover();
}, { passive: true });
document.addEventListener('scroll', hideThreadHover, { capture: true, passive: true });

// Re-rendered working chips join the page clock instead of restarting their animation.
document.addEventListener('animationstart', (event) => {
  if (event.animationName !== 'orb' || !(event.target instanceof Element)) return;
  for (const animation of event.target.getAnimations({ subtree: true })) if (animation instanceof CSSAnimation && animation.animationName === 'orb') animation.startTime = 0;
});
setInterval(() => {
  for (const time of document.querySelectorAll<HTMLElement>('[data-since]')) time.textContent = elapsed(Number(time.dataset.since));
}, 1000);
$('error').addEventListener('click', () => { $('error').textContent = ''; });
document.addEventListener('pointerdown', (event) => { if (!(event.target instanceof Node && $('notice').contains(event.target))) clearNotice(); });
window.addEventListener('keydown', (event) => { if (event.key === 'Escape') clearNotice(); });
blockBrowserShortcuts();
setupFind();
setupCodeCopy();
setupCodeRefs();
setupChapterLinks();
document.addEventListener('mousemove', (event) => {
  ui.pointer = event;
  if (event.metaKey || event.ctrlKey) probeAt(event);
  else if (ui.hovered) { ui.hovered = undefined; showLink(); }
});
document.addEventListener('click', (event) => {
  if (!(event.metaKey || event.ctrlKey)) return;
  const cell = closestTo(event, 'td.code[data-line]');
  if (!cell) return;
  const column = columnAt(cell, event);
  const target = lookupTarget(cell);
  if (column === undefined || !target) return;
  event.preventDefault();
  $('error').textContent = '';
  post({ action: 'definition', ...target, line: Number(cell.dataset.line), column });
});
for (const type of ['keydown', 'keyup'] as const) {
  window.addEventListener(type, (event) => {
    const held = event.metaKey || event.ctrlKey;
    document.body.classList.toggle('peeking', held);
    if (held && ui.pointer) probeAt(ui.pointer);
    else if (!held) { clearTimeout(ui.probeTimer); ui.hovered = undefined; showLink(); }
  });
}
window.addEventListener('blur', () => { ui.hovered = undefined; showLink(); });
window.addEventListener('keydown', (event) => { if (event.key === 'Escape' && peeks.length && !(event.target instanceof HTMLTextAreaElement)) closePeek(); });
$('peek-close').addEventListener('click', closePeek);
showPeekWidth();
$('peek-resize').addEventListener('pointerdown', (event) => {
  if (event.button !== 0) return;
  event.preventDefault();
  const handle = $('peek-resize');
  handle.setPointerCapture(event.pointerId);
  document.body.classList.add('resizing');
  const move = (moved: PointerEvent): void => {
    prefs.peekWidth = Math.round(Math.min(window.innerWidth - 16, Math.max(320, window.innerWidth - moved.clientX - 8)));
    showPeekWidth();
  };
  const stop = (): void => {
    handle.removeEventListener('pointermove', move);
    document.body.classList.remove('resizing');
    save();
  };
  handle.addEventListener('pointermove', move);
  handle.addEventListener('pointerup', stop, { once: true });
  handle.addEventListener('pointercancel', stop, { once: true });
});
$('peek-resize').addEventListener('dblclick', () => { prefs.peekWidth = undefined; showPeekWidth(); save(); });
$('peek-back').addEventListener('click', () => { if (ui.peekAt > 0) { ui.peekAt -= 1; renderPeek(); } });
$('peek-forward').addEventListener('click', () => { if (ui.peekAt < peeks.length - 1) { ui.peekAt += 1; renderPeek(); } });
$('peek-open').addEventListener('click', () => {
  const peek = peeks[ui.peekAt];
  if (peek) post({ action: 'open-definition', peek: peek.id });
});
$('tab-guide').addEventListener('click', () => { setView('code', 'guide'); });
$('tab-files').addEventListener('click', () => { setView('code', 'files'); });
$('tab-conversation').addEventListener('click', () => { setView('overview'); });
$('range').addEventListener('click', openRangeMenu);
$<HTMLInputElement>('file-filter').value = prefs.fileFilter;
$('file-filter').addEventListener('input', () => { prefs.fileFilter = $<HTMLInputElement>('file-filter').value; applyFilters(); });
$('file-filter').addEventListener('keydown', (event) => { if (event.key === 'Escape') { $<HTMLInputElement>('file-filter').value = ''; prefs.fileFilter = ''; applyFilters(); $('file-filter').blur(); } });
$('filter-clear').addEventListener('click', () => { $<HTMLInputElement>('file-filter').value = ''; prefs.fileFilter = ''; applyFilters(); $('file-filter').focus(); });
$('filter-clear').hidden = prefs.fileFilter === '';
$('filter-menu').addEventListener('click', openFilterMenu);
$('nav-toggle').addEventListener('click', () => { prefs.listHidden = !prefs.listHidden; save(); showListToggle(); });
showNavWidth();
$('nav-resize').addEventListener('pointerdown', (event) => {
  if (event.button !== 0) return;
  event.preventDefault();
  const handle = $('nav-resize');
  const left = $('nav-col').getBoundingClientRect().left;
  handle.setPointerCapture(event.pointerId);
  handle.classList.add('dragging');
  document.body.classList.add('resizing');
  const move = (moved: PointerEvent): void => {
    prefs.navWidth = Math.round(Math.min(window.innerWidth / 2, Math.max(160, moved.clientX - left)));
    showNavWidth();
  };
  const stop = (): void => {
    handle.removeEventListener('pointermove', move);
    handle.classList.remove('dragging');
    document.body.classList.remove('resizing');
    save();
  };
  handle.addEventListener('pointermove', move);
  handle.addEventListener('pointerup', stop, { once: true });
  handle.addEventListener('pointercancel', stop, { once: true });
});
$('nav-resize').addEventListener('dblclick', () => { prefs.navWidth = undefined; showNavWidth(); save(); });
showListToggle();
$('fold-conversation').addEventListener('click', () => { prefs.conversationFolded = !prefs.conversationFolded; save(); if (received.current) renderConversation(received.current, true); });
$('filter-menu').setAttribute('aria-pressed', String(filtersOn()));
window.addEventListener('keydown', onShortcut);
$('commit-batch').addEventListener('click', () => { if (batch.size) changePullRequest({ action: 'commit-suggestions', picked: [...batch.values()] }); });
$('view-menu').addEventListener('click', openViewMenu);
window.addEventListener('keydown', (event) => { if (event.key === 'Escape' && ui.asking) stopAsking(); });
window.addEventListener('message', (event: MessageEvent) => {
  const frame = event.source ? [...document.querySelectorAll<HTMLIFrameElement>('iframe.html-preview')].find((node) => node.contentWindow === event.source) : undefined;
  if (frame) frameMessage(frame, event.data);
  else onExtensionMessage(event.data as ExtensionMessage);
});
mountHeader();
watchAgentPanel();
render(initial.state);
window.addEventListener('scroll', () => {
  if (ui.navFrame || prefs.view === 'overview') return;
  ui.navFrame = requestAnimationFrame(() => { ui.navFrame = 0; markCurrentNavFile(false); markEndingFiles(); });
}, { passive: true });
// On wide pages the bar sticks with a negative top, so the header's top row scrolls away; once it is gone the page counts as folded.
let barStart = 0;
const foldHeader = (): void => {
  const top = parseFloat(getComputedStyle($('files-bar')).top) || 0;
  const fold = top < 0 ? Math.min(1, window.scrollY / (barStart - top)) : 0;
  if ((fold === 1) !== (document.body.dataset['compact'] !== undefined)) document.body.toggleAttribute('data-compact', fold === 1);
};
window.addEventListener('scroll', foldHeader, { passive: true });
// Lists and file heads stick under the header and the tab row, which holds the diff controls.
const bars = new ResizeObserver(() => {
  fitPush();
  fitRange();
  const bar = $('files-bar');
  const row = $('tabs-row');
  const style = document.body.style;
  style.setProperty('--head-height', row.offsetTop + 'px');
  // Where the bar sits in the page before it sticks; while stuck its place on screen no longer says.
  const barBox = bar.getBoundingClientRect();
  if (barBox.top > (parseFloat(getComputedStyle(bar).top) || 0) + 0.5) barStart = barBox.top + window.scrollY;
  const toolbar = $('head').querySelector<HTMLElement>(':scope > .toolbar');
  if (toolbar) {
    // Measured without the slide the scroll gave it so far.
    const slid = new DOMMatrixReadOnly(getComputedStyle(toolbar).transform).m42;
    const actions = toolbar.getBoundingClientRect();
    const tabsRow = row.getBoundingClientRect();
    const shift = tabsRow.top + tabsRow.height / 2 - (actions.top - slid + actions.height / 2);
    // The actions hold still on screen while the top row scrolls away, through a scroll-driven animation; a scroll handler would lag a frame behind the scroll. The tab row sticks where it lines up with them.
    style.setProperty('--fold-shift', shift + 'px');
    style.setProperty('--bar-stuck-top', (barStart - shift) + 'px');
    style.setProperty('--toolbar-width', toolbar.offsetWidth + 'px');
  }
  const tabs = bar.offsetHeight + Math.min(parseFloat(getComputedStyle(bar).top) || 0, 0);
  style.setProperty('--tabs-height', tabs + 'px');
  style.setProperty('--bar-height', tabs + 'px');
  foldHeader();
});
bars.observe($('files-bar'));
bars.observe($('head'));
post({ action: 'ready' });
sendThemeColors();
// VS Code rewrites the page's theme variables and body class when the theme changes.
const themeWatch = new MutationObserver(sendThemeColors);
themeWatch.observe(document.documentElement, { attributes: true, attributeFilter: ['style'] });
themeWatch.observe(document.body, { attributes: true, attributeFilter: ['class'] });
