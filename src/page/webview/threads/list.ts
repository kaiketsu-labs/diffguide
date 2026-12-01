/** Thread lists and the thread hover card. */
import { fileTree, treeOrder } from '../../../core/fileTree.js';
import { nameLine } from '../conversation/message.js';
import { $, chevronMark, el, icon, timeLabel } from '../dom.js';
import { filteredFiles, filtersOn } from '../files/filters.js';
import { jump } from '../files/table.js';
import { threadKind } from '../review/review.js';
import { guided, hostName, prefs, received, ui } from '../state.js';
import { post } from '../transport.js';
import type { Thread, ThreadKind } from '../types.js';
import { allThreads, inFiles, standalone } from './model.js';
import { avatar, kindLabel, kindMark, kindName } from './threadBox.js';

/** The Threads section of the file list: threads on files the filters leave by title, open ones first, each in page order; a click jumps to the thread. Each starts with its kind's icon, grey once resolved. */
export function renderNavThreads(): void {
  const pageFiles = received.files ?? [];
  const order = new Map(treeOrder(fileTree(pageFiles)).map((file, index) => [file.path, index]));
  const shown = new Set(filteredFiles(pageFiles).map((file) => file.path));
  const threads = allThreads().filter((thread) => standalone(thread) && (prefs.view !== 'code' || guided() || inFiles(thread)) && (shown.has(thread.path) || (!order.has(thread.path) && !filtersOn())))
    .sort((left, right) => Number(left.resolved) - Number(right.resolved) || (order.get(left.path) ?? Infinity) - (order.get(right.path) ?? Infinity)
      || left.path.localeCompare(right.path) || left.startLine - right.startLine);
  const panel = $('nav-threads');
  const loadError = received.current?.githubError;
  panel.hidden = threads.length === 0 && loadError === undefined;
  const list = el('ul', 'nav-list');
  if (loadError !== undefined) list.append(el('li', 'bad', `Could not load ${hostName()} comments: ` + loadError));
  for (const thread of threads) {
    const kind = threadKind(thread);
    const row = el('button', 'nav-file nav-thread ' + kind + (thread.resolved ? ' resolved' : ''));
    hoverPreview(row, thread);
    const mark = el('span', 'nav-kind');
    mark.append(icon(kindMark(kind)));
    row.append(mark, el('span', 'nav-name', threadTitle(thread)));
    row.title = kindName(kind) + ' · ' + thread.location;
    row.addEventListener('click', () => { jump(thread); });
    const item = el('li');
    item.append(row);
    list.append(item);
  }
  const head = el('button', 'nav-head nav-section');
  head.setAttribute('aria-expanded', String(!ui.threadsFolded));
  head.append(chevronMark(ui.threadsFolded), 'Threads', el('span', 'muted', String(threads.length)));
  head.addEventListener('click', () => { ui.threadsFolded = !ui.threadsFolded; renderNavThreads(); });
  panel.classList.toggle('folded', ui.threadsFolded);
  panel.replaceChildren(head, list);
}

/** A thread's name in lists: its title, or the first line of its first message. */
export function threadTitle(thread: Thread): string {
  return (thread.source === 'local' ? thread.title : undefined) ?? thread.text.split('\n')[0] ?? '';
}

/** Plain text with `backtick` spans shown as code. */
function inlineCode(text: string): Node[] {
  return text.split('`').map((part, index) => index % 2 === 1 ? el('code', '', part) : document.createTextNode(part));
}

/** One thread as a row: where on the left, the text in a column that lines up, status on the right only when it adds something. */
/** Your pending review's comments under Finish your review, in page order; a click jumps to the thread. */
export function renderPendingList(reviewing: boolean): void {
  const list = $('pending-list');
  const order = new Map((received.files ?? []).map((file, index) => [file.path, index]));
  const threads = (received.current?.github ?? []).filter((thread) => thread.messages.some((message) => message.pending))
    .sort((left, right) => (order.get(left.path) ?? Infinity) - (order.get(right.path) ?? Infinity) || left.path.localeCompare(right.path) || left.startLine - right.startLine);
  list.hidden = !reviewing || threads.length === 0;
  list.replaceChildren(...list.hidden ? [] : threads.flatMap((thread) => thread.messages.filter((message) => message.pending).map((message) => {
    const row = threadRow({ ...thread, source: 'github', text: message.body, messages: [message] }, 'github');
    row.querySelector('.state')?.replaceChildren();
    return row;
  })));
}

export function threadRow(thread: Thread, kind: ThreadKind, nested = false): HTMLElement {
  const item = el('li', 'card-thread ' + kind + (nested ? ' nested' : ''));
  hoverPreview(item, thread);
  item.addEventListener('click', () => jump(thread));
  const text = el('span', 'text');
  text.append(...inlineCode((thread.source === 'local' ? thread.title : undefined) ?? thread.text));
  const status = kind === 'analysis' || kind === 'review' ? '' : thread.status;
  const working = thread.source === 'local' ? thread.working : undefined;
  const [name = '', line = ''] = (thread.location.split('/').pop() ?? '').split(/(?=:\d+$)/u);
  const where = el('span', 'where');
  where.append(el('span', 'name', name), line);
  const state = el('span', 'state', working ? '' : status);
  if (working) state.append(el('span', 'chip agent working', working));
  item.append(where, text, state);
  if (thread.url) {
    const link = el('a', 'open', '↗');
    link.title = `Open on ${hostName()}`;
    link.addEventListener('click', (event) => { event.stopPropagation(); post({ action: 'github', id: thread.id }); });
    item.append(link);
  }
  return item;
}

/** The one hover preview of a thread, shared by every item that shows it. */
export const threadHover = el('div', 'thread-hover');
let threadHoverTimer = 0;

/** Shows `thread`'s kind, status, place and latest message when the pointer rests on `node`. */
function hoverPreview(node: HTMLElement, thread: Thread): void {
  node.addEventListener('mouseenter', () => {
    clearTimeout(threadHoverTimer);
    // Once a card is open, sliding onto the next item swaps it at once instead of waiting again.
    if (threadHover.matches(':popover-open')) showThreadHover(node, thread);
    else threadHoverTimer = window.setTimeout(() => { if (node.isConnected) showThreadHover(node, thread); }, 400);
  });
  node.addEventListener('mouseleave', () => {
    clearTimeout(threadHoverTimer);
    // A short grace, so crossing the gap between two items keeps the card open.
    threadHoverTimer = window.setTimeout(hideThreadHover, 150);
  });
  node.addEventListener('mousedown', hideThreadHover);
}

export function hideThreadHover(): void {
  clearTimeout(threadHoverTimer);
  ui.threadHoverAnchor = undefined;
  if (threadHover.matches(':popover-open')) threadHover.hidePopover();
}

function showThreadHover(anchor: HTMLElement, thread: Thread): void {
  const kind = threadKind(thread);
  const head = el('div', 'thread-hover-head');
  const working = thread.source === 'local' ? thread.working : undefined;
  head.append(kindLabel(kind), el('span', 'where', thread.location), el('span', 'gap'));
  if (working) head.append(el('span', 'chip agent working', working));
  else if (thread.status) head.append(el('span', 'muted', thread.status));
  threadHover.className = 'thread-hover ' + kind + (thread.resolved ? ' resolved' : '');
  threadHover.replaceChildren(head);
  const latest = thread.messages.at(-1);
  if (latest !== undefined) {
    const fromAgent = !('avatarUrl' in latest) && latest.author === 'claude';
    const author = 'avatarUrl' in latest ? latest.author : fromAgent ? 'Claude' : 'You';
    const item = el('div', 'msg thread-hover-msg');
    const body = el('div', 'msg-text');
    body.innerHTML = latest.html;
    const earlier = thread.messages.length - 1;
    item.append(nameLine(avatar(latest, author), 'avatarUrl' in latest ? author : undefined, [...timeLabel(latest.createdAt), ...earlier ? [earlier + (earlier === 1 ? ' earlier message' : ' earlier messages')] : []], { agent: fromAgent }), body);
    threadHover.append(item);
  }
  ui.threadHoverAnchor = anchor;
  threadHover.showPopover();
  const box = anchor.getBoundingClientRect();
  const height = threadHover.offsetHeight;
  const width = threadHover.offsetWidth;
  const top = (y: number): string => Math.max(8, Math.min(y, window.innerHeight - 8 - height)) + 'px';
  // Beside the file list the card opens to its right, so it never covers the other threads.
  const list = anchor.closest('#nav-col')?.getBoundingClientRect();
  if (list && list.right + 8 + width <= window.innerWidth - 8) {
    threadHover.style.top = top(box.top - 9);
    threadHover.style.left = list.right + 8 + 'px';
    return;
  }
  const below = box.bottom + 4 + height <= window.innerHeight - 8;
  threadHover.style.top = Math.max(8, below ? box.bottom + 4 : box.top - 4 - height) + 'px';
  threadHover.style.left = Math.max(8, Math.min(box.left, window.innerWidth - 8 - width)) + 'px';
}
