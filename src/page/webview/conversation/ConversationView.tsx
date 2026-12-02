/** The Conversation tab, drawn by React into `#timeline` and `#conversation-form` with the classes and structure the DOM version had. Comment bodies, tools and threads are still built by the page's DOM helpers, which the diff threads share. */
import { type ReactNode, useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';
import { type Root, createRoot } from 'react-dom/client';
import type { ConversationComment, TimelineItem } from '../../../core/forge.js';
import { icons } from '../../icons.js';
import type { OverviewState } from '../../protocol.js';
import { Adopt, Fill, IconButton } from '../bridge.js';
import { $, el, personAvatar, timeLabel } from '../dom.js';
import { showCommits } from '../range.js';
import { prefs, save, ui } from '../state.js';
import { threadRow } from '../threads/list.js';
import { commentThreads } from '../threads/model.js';
import { sending, threadBox } from '../threads/threadBox.js';
import { post } from '../transport.js';
import type { CommentPlace, Intent } from '../types.js';
import { commentBody, commentTools } from './comment.js';
import { githubField } from './mentions.js';
import { nameLine } from './message.js';
import { checkMark, commentAsks, commitTitle, reviewComments } from './timeline.js';

type Item = Extract<TimelineItem, { kind: 'comment' | 'review' }>;
type Commit = Extract<TimelineItem, { kind: 'commit' }>;

/** One entry of the timeline: a comment or review, an event, or consecutive pushes. */
export type Entry =
  | { readonly kind: 'comment'; readonly key: string; readonly item: Item }
  | { readonly kind: 'event'; readonly key: string; readonly item: Extract<TimelineItem, { kind: 'event' }> }
  | { readonly kind: 'commits'; readonly key: string; readonly commits: readonly Commit[] };

/** What one redraw lays out; each redraw has a new `tick`, which rebuilds the parts the page's DOM helpers draw. */
export interface ConversationLayout {
  readonly tick: number;
  readonly state: OverviewState;
  readonly entries: readonly Entry[];
  /** How many of the oldest entries a Show button hides. */
  readonly hidden: number;
  readonly place: (item: Item) => CommentPlace;
  readonly redraw: () => void;
}

const reviewVerbs: Record<Extract<TimelineItem, { kind: 'review' }>['state'], string> = {
  approved: 'approved these changes', changes: 'requested changes', commented: 'reviewed', dismissed: 'reviewed, since dismissed', pending: 'started a review',
};

let roots: { readonly timeline: Root; readonly form: Root } | undefined;
let current: ConversationLayout | undefined;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void): (() => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const latest = (): ConversationLayout | undefined => current;

/** Draw the conversation from `layout`, mounting the two roots the first time. */
export function showConversation(timeline: HTMLElement, form: HTMLElement, layout: ConversationLayout): void {
  current = layout;
  flushSync(() => {
    if (!roots) {
      roots = { timeline: createRoot(timeline), form: createRoot(form) };
      roots.timeline.render(<Timeline />);
      roots.form.render(<Form />);
    }
    for (const listener of listeners) listener();
  });
}

function Timeline(): ReactNode {
  const layout = useSyncExternalStore(subscribe, latest);
  if (!layout) return null;
  const { state, entries, hidden } = layout;
  if (!state.conversation) return <div className="muted">{state.conversationError ? 'Could not load the conversation: ' + state.conversationError : 'Loading conversation…'}</div>;
  if (!entries.length) return <div className="muted">No comments yet.</div>;
  return <>
    {hidden > 0 ? <IconButton className="quiet timeline-more" svg={icons.show} label={'Show ' + hidden + ' earlier entries'} onClick={() => { ui.conversationAll = true; layout.redraw(); }} /> : null}
    {entries.slice(hidden).map((entry) => entry.kind === 'comment' ? <CommentCard key={entry.key} item={entry.item} layout={layout} />
      : entry.kind === 'event' ? <EventItem key={entry.key} item={entry.item} layout={layout} /> : <CommitGroup key={entry.key} commits={entry.commits} layout={layout} />)}
  </>;
}

/** The name line every entry starts with, built by `nameLine` so threads in the diff share it. */
function Head({ tick, make }: { readonly tick: number; readonly make: () => HTMLElement }): ReactNode {
  return <Fill as="div" className="msg-head" version={String(tick)} make={() => [...make().childNodes]} />;
}

/** A comment, review or approval: one card holding one message, and under a hairline a review's inline comments. */
function CommentCard({ item, layout }: { readonly item: Item; readonly layout: ConversationLayout }): ReactNode {
  const place = layout.place(item);
  const version = String(layout.tick);
  const verb = item.kind === 'review' ? reviewVerbs[item.state] : 'commented';
  const threads = commentThreads(item.id);
  const comments = item.kind === 'review' ? reviewComments(item) : [];
  const list = el('ul', 'review-comments');
  list.append(...comments.map(({ thread, message }) => threadRow({ ...thread, source: 'github', text: message.body, messages: [message] }, 'github')));
  return <div className="timeline-item comment" id={'comment-' + item.id}>
    <div className="msg">
      <Head tick={layout.tick} make={() => nameLine(personAvatar(item.avatarUrl, item.authorName ?? item.author, item.author), item.author, [verb, ...timeLabel(item.createdAt), ...item.edited ? ['edited'] : []], { tools: commentTools(item, place) })} />
      <div className="msg-main">
        {item.bodyHtml.trim() || item.kind !== 'review' ? <Fill as="div" className="dom" version={version} make={() => commentBody(item, place)} /> : null}
        {commentAsks.has(item.id) ? <CommentAsk comment={item} place={place} /> : null}
        {threads.length ? <Fill as="div" className="dom" version={version} make={() => threads.map(threadBox)} /> : null}
      </div>
    </div>
    {comments.length ? <Adopt node={list} /> : null}
  </div>;
}

/** A note for the agent under a conversation comment; Ask or Implement opens a local thread about the whole PR that quotes the comment. */
function CommentAsk({ comment, place }: { readonly comment: ConversationComment; readonly place: CommentPlace }): ReactNode {
  const key = 'comment-ask:' + comment.id;
  const busy = sending.has(key);
  const cancel = (): void => { commentAsks.delete(comment.id); place.redraw(); };
  const send = (intent: Intent): void => {
    if (sending.has(key)) return;
    sending.add(key);
    $('error').textContent = '';
    place.redraw();
    post({ action: 'comment-ask', form: key, id: comment.id, text: commentAsks.get(comment.id) ?? '', intent });
  };
  const placeholder = 'Tell the agent what to do, or leave empty';
  return <div className="thread draft">
    <div className="strip"><span className="title">New comment</span><span className="gap" /><span className="muted">Whole PR</span></div>
    <textarea data-draft={key} aria-label={placeholder} placeholder={placeholder} defaultValue={commentAsks.get(comment.id) ?? ''}
      onInput={(event) => { commentAsks.set(comment.id, event.currentTarget.value); }}
      onKeyDown={(event) => {
        if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); send('ask'); } else if (event.key === 'Escape') cancel();
      }} />
    <div className="row actions composer-actions">
      <span className="gap" />
      <IconButton className="quiet" svg={icons.close} label="Cancel" onClick={cancel} />
      <IconButton className="agent-outline" svg={icons.agentImplement} label="Implement" title="Only the agent sees it. Agent changes the code" disabled={busy} onClick={() => { send('implement'); }} />
      <IconButton className="agent" svg={icons.agentAsk} label={busy ? 'Sending…' : 'Ask'} title="Only the agent sees it. Agent answers in a local thread without editing" disabled={busy} onClick={() => { send('ask'); }} />
    </div>
  </div>;
}

/** An event is a name line with no card: who, what happened and when. */
function EventItem({ item, layout }: { readonly item: Extract<TimelineItem, { kind: 'event' }>; readonly layout: ConversationLayout }): ReactNode {
  return <div className="timeline-item event">
    <Head tick={layout.tick} make={() => nameLine(personAvatar(item.avatarUrl, item.actor, item.actor), item.actor, [item.text, ...timeLabel(item.createdAt)])} />
  </div>;
}

/** Consecutive pushes as one entry, with a button per commit that shows only its changes. */
function CommitGroup({ commits, layout }: { readonly commits: readonly Commit[]; readonly layout: ConversationLayout }): ReactNode {
  const authors = [...new Set(commits.map((commit) => commit.author))];
  const first = commits[0];
  const last = commits.at(-1);
  return <div className="timeline-item commits">
    <Head tick={layout.tick} make={() => nameLine(personAvatar(first?.avatarUrl ?? '', authors[0], authors.join(', ')), authors.join(', '), ['added ' + commits.length + (commits.length === 1 ? ' commit' : ' commits'), ...last ? timeLabel(last.createdAt) : []])} />
    <div className="commit-list">
      {commits.map((commit) => <div key={commit.id} className="commit-row" title={commitTitle(commit)}>
        <button className="ref" title="Show this commit's changes" onClick={() => { showCommits(commit.oid, commit.oid); }}>{commit.oid.slice(0, 7)}</button>
        <span className="text">{commit.headline}</span>
        {checkMark(commit).map((node) => <Adopt key="checks" node={node} />)}
      </div>)}
    </div>
  </div>;
}

/** The box for a new comment. */
function Form(): ReactNode {
  const layout = useSyncExternalStore(subscribe, latest);
  if (!layout?.state.conversation) return null;
  const key = 'conversation';
  const busy = sending.has(key);
  const submit = (): void => {
    if (!prefs.conversationDraft.trim() || sending.has(key)) return;
    sending.add(key);
    $('error').textContent = '';
    layout.redraw();
    post({ action: 'conversation-comment', form: key, text: prefs.conversationDraft });
  };
  return <>
    <Fill as="div" className="dom" version={String(layout.tick)} make={() => [githubField(key, prefs.conversationDraft, 'Add a comment', (value) => { prefs.conversationDraft = value; save(); }, submit, () => undefined)]} />
    <div className="row composer-actions">
      <span className="gap" />
      <IconButton className="primary" svg={busy ? '' : icons.comment} label={busy ? 'Sending…' : 'Comment'} disabled={busy} onClick={submit} />
    </div>
  </>;
}
