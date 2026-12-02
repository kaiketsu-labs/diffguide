/** Thread lists and the thread hover card. */
import type { ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { type Root, createRoot } from 'react-dom/client';
import { fileTree, treeOrder } from '../../../core/fileTree.js';
import { Adopt } from '../bridge.js';
import { nameLine } from '../conversation/message.js';
import { $, el, timeLabel } from '../dom.js';
import { filteredFiles, filtersOn } from '../files/filters.js';
import { jump } from '../files/table.js';
import { threadKind } from '../review/review.js';
import { guided, hostName, prefs, received, ui } from '../state.js';
import { post } from '../transport.js';
import type { Thread, ThreadKind } from '../types.js';
import { allThreads, inFiles, standalone } from './model.js';
import { avatar, kindLabel, kindMark, kindName } from './threadBox.js';

const roots = new Map<HTMLElement, Root>();

/** Draw `node` into `target` now, through the one React root kept for `target`. */
function draw(target: HTMLElement, node: ReactNode): void {
  let root = roots.get(target);
  if (!root) { root = createRoot(target); roots.set(target, root); }
  const shown = root;
  flushSync(() => { shown.render(node); });
}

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
  panel.classList.toggle('folded', ui.threadsFolded);
  draw(panel, <NavThreads threads={threads} loadError={loadError} />);
}

function NavThreads({ threads, loadError }: { readonly threads: readonly Thread[]; readonly loadError: string | undefined }): ReactNode {
  return <>
    <button className="nav-head nav-section" aria-expanded={!ui.threadsFolded} onClick={() => { ui.threadsFolded = !ui.threadsFolded; renderNavThreads(); }}>
      <span className={ui.threadsFolded ? 'chevron closed' : 'chevron'} />Threads<span className="muted">{String(threads.length)}</span>
    </button>
    <ul className="nav-list">
      {loadError === undefined ? null : <li className="bad">{`Could not load ${hostName()} comments: ` + loadError}</li>}
      {threads.map((thread) => {
        const kind = threadKind(thread);
        return <li key={thread.source + ':' + thread.id}>
          <button className={'nav-file nav-thread ' + kind + (thread.resolved ? ' resolved' : '')} title={kindName(kind) + ' · ' + thread.location} onClick={() => { jump(thread); }} {...hoverProps(thread)}>
            <span className="nav-kind" dangerouslySetInnerHTML={{ __html: kindMark(kind) }} /><span className="nav-name">{threadTitle(thread)}</span>
          </button>
        </li>;
      })}
    </ul>
  </>;
}

/** A thread's name in lists: its title, or the first line of its first message. */
export function threadTitle(thread: Thread): string {
  return (thread.source === 'local' ? thread.title : undefined) ?? thread.text.split('\n')[0] ?? '';
}

/** Plain text with `backtick` spans shown as code. */
function InlineCode({ text }: { readonly text: string }): ReactNode {
  return text.split('`').map((part, index) => index % 2 === 1 ? <code key={index}>{part}</code> : part);
}

/** Your pending review's comments under Finish your review, in page order; a click jumps to the thread. */
export function renderPendingList(reviewing: boolean): void {
  const list = $('pending-list');
  const order = new Map((received.files ?? []).map((file, index) => [file.path, index]));
  const threads = (received.current?.github ?? []).filter((thread) => thread.messages.some((message) => message.pending))
    .sort((left, right) => (order.get(left.path) ?? Infinity) - (order.get(right.path) ?? Infinity) || left.path.localeCompare(right.path) || left.startLine - right.startLine);
  list.hidden = !reviewing || threads.length === 0;
  draw(list, list.hidden ? null : threads.flatMap((thread) => thread.messages.filter((message) => message.pending).map((message) =>
    <ThreadRow key={message.id} thread={{ ...thread, source: 'github', text: message.body, messages: [message] }} kind="github" withoutState />)));
}

/** The `li` element's class, shared by the React row and the DOM one. */
function rowClass(kind: ThreadKind, nested: boolean): string {
  return 'card-thread ' + kind + (nested ? ' nested' : '');
}

/** One thread as a row: where on the left, the text in a column that lines up, status on the right only when it adds something. */
function ThreadRow({ thread, kind, nested = false, withoutState = false }: { readonly thread: Thread; readonly kind: ThreadKind; readonly nested?: boolean; readonly withoutState?: boolean }): ReactNode {
  return <li className={rowClass(kind, nested)} onClick={() => { jump(thread); }} {...hoverProps(thread)}><RowParts thread={thread} kind={kind} withoutState={withoutState} /></li>;
}

/** `ThreadRow` for code that builds the page with DOM calls. */
export function threadRow(thread: Thread, kind: ThreadKind, nested = false): HTMLElement {
  const item = el('li', rowClass(kind, nested));
  const hover = hoverProps(thread);
  item.addEventListener('mouseenter', () => { hover.onMouseEnter({ currentTarget: item }); });
  item.addEventListener('mouseleave', hover.onMouseLeave);
  item.addEventListener('mousedown', hover.onMouseDown);
  item.addEventListener('click', () => { jump(thread); });
  const root = createRoot(item);
  flushSync(() => { root.render(<RowParts thread={thread} kind={kind} withoutState={false} />); });
  return item;
}

function RowParts({ thread, kind, withoutState }: { readonly thread: Thread; readonly kind: ThreadKind; readonly withoutState: boolean }): ReactNode {
  const status = kind === 'analysis' || kind === 'review' ? '' : thread.status;
  const working = thread.source === 'local' ? thread.working : undefined;
  const [name = '', line = ''] = (thread.location.split('/').pop() ?? '').split(/(?=:\d+$)/u);
  return <>
    <span className="where"><span className="name">{name}</span>{line}</span>
    <span className="text"><InlineCode text={(thread.source === 'local' ? thread.title : undefined) ?? thread.text} /></span>
    <span className="state">{withoutState ? null : working ? <span className="chip agent working">{working}</span> : status}</span>
    {thread.url ? <a className="open" title={`Open on ${hostName()}`} onClick={(event) => { event.stopPropagation(); post({ action: 'github', id: thread.id }); }}>↗</a> : null}
  </>;
}

/** The one hover preview of a thread, shared by every item that shows it. */
export const threadHover = el('div', 'thread-hover');
let threadHoverTimer = 0;

/** Show `thread`'s kind, status, place and latest message when the pointer rests on the item. */
function hoverProps(thread: Thread): { onMouseEnter(event: { readonly currentTarget: HTMLElement }): void; onMouseLeave(): void; onMouseDown(): void } {
  return {
    onMouseEnter: ({ currentTarget: node }) => {
      clearTimeout(threadHoverTimer);
      // Once a card is open, sliding onto the next item swaps it at once instead of waiting again.
      if (threadHover.matches(':popover-open')) showThreadHover(node, thread);
      else threadHoverTimer = window.setTimeout(() => { if (node.isConnected) showThreadHover(node, thread); }, 400);
    },
    onMouseLeave: () => {
      clearTimeout(threadHoverTimer);
      // A short grace, so crossing the gap between two items keeps the card open.
      threadHoverTimer = window.setTimeout(hideThreadHover, 150);
    },
    onMouseDown: hideThreadHover,
  };
}

export function hideThreadHover(): void {
  clearTimeout(threadHoverTimer);
  ui.threadHoverAnchor = undefined;
  if (threadHover.matches(':popover-open')) threadHover.hidePopover();
}

function HoverCard({ thread }: { readonly thread: Thread }): ReactNode {
  const working = thread.source === 'local' ? thread.working : undefined;
  const latest = thread.messages.at(-1);
  return <>
    <div className="thread-hover-head">
      <Adopt node={kindLabel(threadKind(thread))} /><span className="where">{thread.location}</span><span className="gap" />
      {working ? <span className="chip agent working">{working}</span> : thread.status ? <span className="muted">{thread.status}</span> : null}
    </div>
    {latest === undefined ? null : <HoverMessage latest={latest} earlier={thread.messages.length - 1} />}
  </>;
}

function HoverMessage({ latest, earlier }: { readonly latest: Thread['messages'][number]; readonly earlier: number }): ReactNode {
  const fromAgent = !('avatarUrl' in latest) && latest.author === 'claude';
  const author = 'avatarUrl' in latest ? latest.author : fromAgent ? 'Claude' : 'You';
  const parts = [...timeLabel(latest.createdAt), ...earlier ? [earlier + (earlier === 1 ? ' earlier message' : ' earlier messages')] : []];
  return <div className="msg thread-hover-msg">
    <Adopt node={nameLine(avatar(latest, author), 'avatarUrl' in latest ? author : undefined, parts, { agent: fromAgent })} />
    <div className="msg-text" dangerouslySetInnerHTML={{ __html: latest.html }} />
  </div>;
}

function showThreadHover(anchor: HTMLElement, thread: Thread): void {
  threadHover.className = 'thread-hover ' + threadKind(thread) + (thread.resolved ? ' resolved' : '');
  // A new key per thread starts the card afresh, as a new card would.
  draw(threadHover, <HoverCard key={thread.source + ':' + thread.id} thread={thread} />);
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
