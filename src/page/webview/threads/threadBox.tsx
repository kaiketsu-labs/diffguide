/** A comment thread under its code: messages and thread actions. */
import { Fragment, type ReactNode, useState } from 'react';
import type { ReviewIntent } from '../../../core/contracts.js';
import type { FileDiff } from '../../../core/unifiedDiff.js';
import { icons } from '../../icons.js';
import type { ExtensionMessage, PageMessage } from '../../protocol.js';
import { watchAnswer } from '../answers.js';
import { Adopt, AgentButton, Button, IconButton, Mount, type Shell } from '../bridge.js';
import { commentBody, commentTools } from '../conversation/comment.js';
import { githubField } from '../conversation/mentions.js';
import { nameLine } from '../conversation/message.js';
import { $, button, el, icon, keepInView, personAvatar, setTip, timeLabel } from '../dom.js';
import { openMenu } from '../Menu.js';
import { renderFiles } from '../files/render.js';
import { linkCodeRefs } from '../files/refs.js';
import { hoverSpan, range } from '../files/selection.js';
import { previewTabs } from '../messages.js';
import { orbCanvas, stepMotion } from '../orb.js';
import { isUnpushed, showCommits } from '../range.js';
import { agentTags, findingMarks, threadKind } from '../review/review.js';
import { collapsed, hostIcon, hostName, prefs, publishing, received, replies, save, ui } from '../state.js';
import { runMotion, stepLog, workingSince } from '../status.js';
import { post } from '../transport.js';
import type { CommentPlace, Intent, StepPick, Thread, ThreadKind } from '../types.js';
import { textarea } from './composer.js';
import { isArchived, nestedIn, redrawThread, setArchived, started } from './model.js';
import { SuggestionCard, SuggestionRow } from './suggestions.js';

type Message = Thread['messages'][number];
export const sending = new Set<string>();
export const threadOpen = new Map<string, boolean>();
/** Threads whose earlier messages the user showed. */
const threadUnfolded = new Set<string>();
/** Threads longer than this show only their latest `unfoldedMessages` until unfolded. */
const foldThreadsAbove = 4;
const unfoldedMessages = 3;

/** The pair for a thread that waits for Claude: it falls asleep while nothing will pick the comment up, and jolts awake once Claude does. */
const waitMotion = (id: string): StepPick => ({ verb }) => {
  const since = workingSince.get(id)?.since;
  if (verb === 'Picked up') return ['pickedUp', since];
  if (verb === 'Waiting for Claude' && !(received.current?.claude.link?.delivering ?? received.current?.claude.running)) return ['waiting', since];
  return [stepMotion(verb)];
};

export function avatar(entry: Message, author: string): HTMLElement {
  if (!('avatarUrl' in entry) && entry.author === 'claude') {
    const node = el('span', 'avatar orb-avatar');
    // Without a role, screen readers drop the aria-label that names the model.
    node.setAttribute('role', 'img');
    // The model that wrote the message, for checking later which one answered.
    setTip(node, 'model' in entry && entry.model !== undefined ? `${author} · ${entry.model}` : author);
    node.append(orbCanvas('avatar'));
    return node;
  }
  const url = 'avatarUrl' in entry ? entry.avatarUrl : received.current?.details?.viewerAvatarUrl ?? '';
  const name = 'avatarUrl' in entry ? entry.authorName ?? entry.author : entry.author === 'human' ? received.current?.details?.viewerName : undefined;
  return personAvatar(url, name, author);
}

/** A GitHub message: a name line with its time, edits and tools, then the text under it and the suggestion's actions. */
function GitHubMessage({ entry, thread, hidden }: { readonly entry: Extract<Message, { readonly avatarUrl: string }>; readonly thread: Extract<Thread, { readonly source: 'github' }>; readonly hidden: boolean }): ReactNode {
  const author = entry.author;
  const place: CommentPlace = {
    kind: 'reviewComment',
    redraw: () => { renderFiles([thread.path]); },
    quote: (text) => {
      const reply = replies.get(thread.id) ?? '';
      replies.set(thread.id, (reply.trim() ? reply.replace(/\s*$/u, '\n\n') : '') + text);
      ui.focusNext = 'reply:' + thread.id;
      save();
      renderFiles([thread.path]);
    },
  };
  const comment = { ...entry, bodyHtml: entry.html };
  const parts = [...entry.pending ? [el('span', 'chip pending', 'Pending')] : [], ...timeLabel(entry.createdAt), ...entry.edited ? ['edited'] : []];
  return <div className={author === 'Claude' ? 'msg from-agent' : 'msg'} hidden={hidden}>
    <Adopt node={nameLine(avatar(entry, author), author, parts, { tools: commentTools(comment, place) })} />
    <div className="msg-main">
      <Mount make={() => commentBody(comment, place)} />
      <SuggestionRow thread={thread} entry={entry} />
    </div>
  </div>;
}

/** A local message: a name line with the mode (Ask, Implement) and the time, then the text, with its suggestions after it and a finding's evidence last. */
function LocalMessage({ entry, thread, index, hidden }: { readonly entry: Message; readonly thread: Thread; readonly index: number; readonly hidden: boolean }): ReactNode {
  const fromAgent = !('avatarUrl' in entry) && entry.author === 'claude';
  const author = 'avatarUrl' in entry ? entry.author : fromAgent ? 'Claude' : 'You';
  const parts = [...'intent' in entry && entry.intent !== undefined ? [intentLabels[entry.intent]] : [], ...timeLabel(entry.createdAt)];
  const suggestions = 'suggestions' in entry ? entry.suggestions : undefined;
  const card = thread.source === 'local' && thread.side === 'new' && suggestions?.length ? <SuggestionCard thread={thread} index={index} suggestions={suggestions} /> : null;
  const [body, evidence] = card ? splitEvidence(entry.html) : [entry.html, undefined];
  const watch = thread.source === 'local' && thread.newAnswer !== undefined && index === thread.messages.length - 1;
  const links = (node: HTMLElement | null): void => { if (node) linkCodeRefs(node); };
  return <div className={fromAgent ? 'msg from-agent' : 'msg'} hidden={hidden} ref={(node: HTMLDivElement | null) => { if (node && watch) watchAnswer(node, thread); }}>
    {/* Local threads hold only you and Claude, and the avatar already says which. */}
    <Adopt node={nameLine(avatar(entry, author), undefined, parts, { agent: fromAgent })} />
    <div className="msg-main">
      <div className="msg-text" ref={links} dangerouslySetInnerHTML={{ __html: body }} />
      {card}
      {evidence === undefined ? null : <div className="msg-text" ref={links} dangerouslySetInnerHTML={{ __html: evidence }} />}
    </div>
  </div>;
}

/** A message's HTML without its trailing details block, and that block: a finding's evidence comes after its fix. */
function splitEvidence(html: string): [string, string | undefined] {
  const template = document.createElement('template');
  template.innerHTML = html;
  const last = template.content.lastElementChild;
  if (!last?.matches('details.md-details')) return [html, undefined];
  last.remove();
  return [template.innerHTML, last.outerHTML];
}

/** Which button sent a human message. */
export const intentLabels: Readonly<Record<ReviewIntent, string>> = { ask: 'Ask', implement: 'Implement', summarize: 'Summarize' };

/** Who can see a thread: Local stays with you and Claude, On GitHub is on the PR, Guide is Claude's note from its guide. */
export const kindMark = (kind: ThreadKind): string => kind === 'github' ? hostIcon() : { local: icons.local, analysis: icons.guide, review: icons.search }[kind];
export const kindName = (kind: ThreadKind): string => kind === 'github' ? `On ${hostName()}` : { local: 'Local', analysis: 'Guide', review: 'Review' }[kind];

export function kindLabel(kind: ThreadKind): HTMLElement {
  const label = el('span', 'source');
  label.append(icon(kindMark(kind)), kindName(kind));
  return label;
}

export function strip<K extends keyof HTMLElementTagNameMap>(tag: K, kind: ThreadKind, note: string, status: readonly string[], right: string, title?: string): HTMLElementTagNameMap[K] {
  const node = el(tag, 'strip');
  const name = kindLabel(kind);
  name.title = note;
  node.append(name, ...(title === undefined ? [] : [el('span', 'title', title)]), el('span', 'gap'), ...(status.length ? [el('span', 'pill state', status.join(' · '))] : []), el('span', 'muted', right));
  return node;
}

/** A thread's one-line head: its source and status as text on the left, such as "Local · answered", the kind in its color and the status in grey, and its place on the right. Only a thread about a whole file or PR, or one outside the diff's lines, names its place. */
function ThreadHead({ thread, hidden }: { readonly thread: Thread; readonly hidden: boolean }): ReactNode {
  const github = thread.source === 'github';
  const fromAnalysis = thread.source === 'local' && thread.origin === 'analysis';
  const finding = thread.source === 'local' && thread.origin === 'review' ? thread.finding : undefined;
  const fromClaude = fromAnalysis || (thread.source === 'local' && thread.origin === 'review');
  const status = github ? thread.status.split(' · ') : thread.status.split(' · ').filter((part) => !fromClaude || part !== 'Answered');
  const note = github ? (thread.pending ? 'Only you see it until you submit your review.' : 'Everyone on the PR sees it.') : fromAnalysis ? 'From Claude\'s guide. Reply to ask about it.' : fromClaude ? 'From Claude\'s code review. Reply to ask about it.' : 'Only you and Claude see it.';
  const place = thread.scope === 'pullRequest' ? 'Whole PR' : thread.scope === 'file' ? 'Whole file' : (thread.side === 'old' ? 'Base · ' : '') + range(thread.startLine, thread.endLine, thread.source === 'local' && thread.marked !== undefined ? thread.columns : undefined);
  const source = kindLabel(threadKind(thread));
  source.title = note;
  return <summary className="strip" hidden={hidden} onClick={(event) => {
    const box = event.currentTarget.parentElement;
    if (box instanceof HTMLDetailsElement && box.open) keepInView(box, event.currentTarget);
  }}>
    <Adopt node={source} />
    {status.filter((part) => part !== '').map((part, index) => <span key={index} className="muted state">{'· ' + part.toLowerCase()}</span>)}
    <span className="gap" />
    {finding === undefined ? null : <Mount make={() => [...agentTags(finding.reviewers), ...findingMarks(finding)]} />}
    <span className={'muted at' + (thread.scope === undefined ? ' line' : '')}>{place}</span>
  </summary>;
}

/** The `details` element's class, id, open state and listeners, shared by the React box and the DOM one. */
function threadFrame(thread: Thread, chapter: boolean): { readonly className: string; readonly id: string; readonly open: boolean; toggled(open: boolean): void; enter(): void; leave(): void } {
  const fromAnalysis = thread.source === 'local' && thread.origin === 'analysis';
  return {
    className: 'thread ' + thread.source + (thread.pending ? ' pending' : '') + (fromAnalysis ? ' analysis' : '') + (thread.source === 'local' && thread.origin === 'review' ? ' review' : '') + (thread.resolved ? ' resolved' : ''),
    id: 'thread-' + thread.id,
    open: chapter || (threadOpen.get(thread.id) ?? !thread.resolved),
    toggled: (open) => { if (open === !thread.resolved) threadOpen.delete(thread.id); else threadOpen.set(thread.id, open); },
    enter: () => { hoverSpan(thread.id); },
    leave: () => { hoverSpan(undefined); },
  };
}

/** A thread as a card: its head, messages, Claude's work on it and its actions. */
export function ThreadBox({ thread, chapter = false }: { readonly thread: Thread; readonly chapter?: boolean }): ReactNode {
  const frame = threadFrame(thread, chapter);
  return <details className={frame.className} id={frame.id} open={frame.open} onToggle={(event) => { frame.toggled(event.currentTarget.open); }} onMouseEnter={frame.enter} onMouseLeave={frame.leave}>
    <ThreadParts thread={thread} chapter={chapter} />
  </details>;
}

/** A guide chapter's conversation: the thread without its strip or Claude's note (the chapter shows it), and an Ask field in place of its buttons. */
export function ChapterThread({ thread }: { readonly thread: Thread }): ReactNode {
  return <ThreadBox thread={thread} chapter />;
}

/** `ThreadBox` for code that builds the page with DOM calls: the `details` element, and what a React parent portals into it. */
export function threadShell(thread: Thread): Shell {
  const frame = threadFrame(thread, false);
  const box = el('details', frame.className);
  box.id = frame.id;
  box.open = frame.open;
  box.addEventListener('toggle', () => { frame.toggled(box.open); });
  box.addEventListener('mouseenter', frame.enter);
  box.addEventListener('mouseleave', frame.leave);
  return { node: box, key: frame.id, content: <ThreadParts thread={thread} chapter={false} /> };
}

function ThreadParts({ thread, chapter }: { readonly thread: Thread; readonly chapter: boolean }): ReactNode {
  const [unfolded, setUnfolded] = useState(threadUnfolded.has(thread.id));
  const folded = thread.messages.length > foldThreadsAbove ? thread.messages.length - unfoldedMessages : 0;
  const nested = thread.source === 'github' ? nestedIn(thread.id) : [];
  const startedBy = (time: string): Thread[] => nested.splice(0, nested.filter((local) => started(local) <= Date.parse(time)).length);
  const parts: ReactNode[] = [];
  thread.messages.forEach((entry, index) => {
    parts.push(...startedBy(entry.createdAt).map((local) => <ThreadBox key={'t:' + local.id} thread={local} />));
    if (chapter && index === 0) return;
    const hidden = index < folded && !unfolded;
    parts.push('avatarUrl' in entry && thread.source === 'github'
      ? <GitHubMessage key={'m:' + index} entry={entry} thread={thread} hidden={hidden} />
      : <LocalMessage key={'m:' + index} entry={entry} thread={thread} index={index} hidden={hidden} />);
    if (index === 0 && folded > 0) {
      parts.push(<IconButton key="unfold" className={'quiet unfold' + (unfolded ? ' shown' : '')} svg={icons.earlier} label={`${unfolded ? 'Hide' : 'Show'} ${folded} earlier ${folded === 1 ? 'message' : 'messages'}`} onClick={() => {
        if (!threadUnfolded.delete(thread.id)) threadUnfolded.add(thread.id);
        setUnfolded(threadUnfolded.has(thread.id));
      }} />);
    }
    const made = thread.source === 'local' ? thread.commits?.filter((commit) => commit.after === index) : undefined;
    if (made?.length) parts.push(<ClaudeCommits key={'c:' + index} commits={made} hidden={hidden} />);
  });
  const unplaced = thread.source === 'local' ? thread.commits?.filter((commit) => commit.after === undefined || commit.after >= thread.messages.length) : undefined;
  if (unplaced?.length) parts.push(<ClaudeCommits key="c:rest" commits={unplaced} hidden={false} />);
  parts.push(...nested.map((local) => <ThreadBox key={'t:' + local.id} thread={local} />));
  return <>
    <ThreadHead thread={thread} hidden={chapter} />
    {parts}
    <ClaudeLive thread={thread} />
    <ThreadFoot thread={thread} chapter={chapter} />
  </>;
}

/** Claude's steps while it works on the thread, with Show terminal and Stop. */
function ClaudeLive({ thread }: { readonly thread: Thread }): ReactNode {
  const working = thread.source === 'local' ? thread.working : undefined;
  if (!working || thread.source !== 'local') return null;
  const progress = thread.progress;
  const controls = el('span', 'step-actions');
  const takeBack = thread.linkedTo === undefined && thread.scope !== 'pullRequest' && thread.messages.at(-1)?.author === 'human';
  if (received.current?.claude.link?.terminal) controls.append(terminalButton());
  // Local mode has no run of its own to stop, so its Stop only takes the comment back.
  if (takeBack) controls.append(withdrawButton(thread));
  else if (!received.current?.localMode) controls.append(stopButton());
  return <div className="claude-live" data-thread={thread.id}>
    <Adopt node={progress === undefined ? stepLog([{ verb: working, done: false }], undefined, controls, waitMotion(thread.id)) : stepLog(progress.steps, progress.startedAt, controls, runMotion(progress))} />
  </div>;
}

/** The thread's foot: its reply form while one is open, else Ask about this chapter, Unarchive, the Publish form, or its actions. */
function ThreadFoot({ thread, chapter }: { readonly thread: Thread; readonly chapter: boolean }): ReactNode {
  const github = thread.source === 'github';
  const key = 'reply:' + thread.id;
  const reply = replies.get(thread.id);
  const openReply = (): void => { replies.set(thread.id, ''); ui.focusNext = key; save(); redrawThread(thread); };
  if (reply !== undefined && !thread.resolved) return <ReplyForm thread={thread} chapter={chapter} reply={reply} />;
  if (chapter) return thread.resolved ? null : <Button label="Ask about this chapter" className="ask-chapter" onClick={openReply} />;
  if (thread.source === 'local' && isArchived(thread)) {
    return <div className="row actions composer-actions rest"><IconButton className="quiet" svg={icons.unarchive} label="Unarchive" onClick={() => { setArchived(thread, false); }} /></div>;
  }
  const draft = thread.source === 'local' ? publishing.get(thread.id) : undefined;
  if (thread.source === 'local' && draft !== undefined && !thread.url) return <PublishForm thread={thread} draft={draft} />;
  return <div className="row actions composer-actions rest">
    <ThreadMenu thread={thread} />
    <IconButton className="resolve" svg={thread.resolved ? icons.reopen : icons.check} label={thread.resolved ? 'Reopen' : 'Resolve'} onClick={() => {
      // A jump to the thread pins it open; resolving should still fold it.
      if (!thread.resolved) threadOpen.delete(thread.id);
      post({ action: github ? 'github-resolve' : 'resolve', id: thread.id, resolved: !thread.resolved });
    }} />
    {thread.resolved ? null : <IconButton className="reply" svg={icons.reply} label="Reply" onClick={openReply} />}
  </div>;
}

/** The reply form: a text field, then Cancel and the ways to send it. */
function ReplyForm({ thread, chapter, reply }: { readonly thread: Thread; readonly chapter: boolean; readonly reply: string }): ReactNode {
  const github = thread.source === 'github';
  const key = 'reply:' + thread.id;
  const [text, setText] = useState(reply);
  const cancel = (): void => { replies.delete(thread.id); save(); redrawThread(thread); };
  const send = (message: PageMessage): void => {
    sending.add(key);
    $('error').textContent = '';
    redrawThread(thread);
    post(message);
  };
  const submit = (intent: Intent = 'ask'): void => {
    const value = replies.get(thread.id) ?? '';
    // A local thread already holds the request, so Implement may go without a note.
    if ((!value.trim() && (github || intent !== 'implement')) || sending.has(key)) return;
    send(github ? { action: 'github-reply', form: key, id: thread.id, text: value } : { action: 'reply', form: key, id: thread.id, text: value, intent });
  };
  const askClaude = (intent: Intent): void => {
    if (sending.has(key)) return;
    send({ action: 'github-ask', form: key, id: thread.id, text: replies.get(thread.id) ?? '', intent });
  };
  const onReply = (value: string): void => { replies.set(thread.id, value); save(); setText(value); };
  const busySending = sending.has(key);
  const primaryLabel = busySending ? 'Sending…' : !github ? 'Ask' : thread.pending ? 'Add to pending review' : `Post on ${hostName()}`;
  return <>
    <Mount make={() => [github ? githubField(key, reply, `Reply on ${hostName()}, or tell the agent what to do`, onReply, () => { submit(); }, cancel) : textarea(key, reply, 'Reply', onReply, () => { submit(); }, cancel)]} />
    <div className="row actions composer-actions">
      <span className="gap" />
      <Button label="Cancel" className="quiet" onClick={cancel} />
      {github || (thread.draft !== undefined && !thread.url && !received.current?.localMode) ? <DraftReplyButton thread={thread} notes={() => replies.get(thread.id) ?? ''} /> : null}
      {github ? <>
        <AgentButton intent="implement" label="Implement" title="Only the agent sees it. Agent changes the code" disabled={busySending} onClick={() => { askClaude('implement'); }} />
        <AgentButton intent="ask" label="Ask" filled={false} title="Only the agent sees it. Agent answers in a local thread without editing" disabled={busySending} onClick={() => { askClaude('ask'); }} />
        <Button label={primaryLabel} className="primary" disabled={busySending} onClick={() => { submit(); }} />
      </> : <>
        {/* A chapter's questions are about understanding, so only code threads offer Implement. */}
        {chapter ? null : <AgentButton intent="implement" label="Implement" title="Agent changes the code. Without a note, it implements what the thread discussed" disabled={busySending} onClick={() => { submit('implement'); }} />}
        <AgentButton intent="ask" label={primaryLabel} title="Agent answers without editing" disabled={busySending || !text.trim()} onClick={() => { submit(); }} />
      </>}
    </div>
    <DraftingLog thread={thread} />
  </>;
}

/** The ··· menu of a thread's less common actions: Publish or Reply on GitHub, and Archive. Nothing when it has none. */
function ThreadMenu({ thread }: { readonly thread: Thread }): ReactNode {
  const rows: { readonly label: string; readonly svg: string; readonly run: () => void }[] = [];
  if (thread.source === 'local' && !thread.url && !received.current?.localMode) rows.push(publishRow(thread));
  else if (thread.source !== 'local' && !thread.url && !received.current?.localMode) rows.push({ label: `Publish to ${hostName()}`, svg: hostIcon(), run: () => post({ action: 'publish', id: thread.id }) });
  if (thread.source === 'local') rows.push({ label: 'Archive', svg: icons.archive, run: () => setArchived(thread, true) });
  if (thread.url) rows.unshift({ label: `Open on ${hostName()}`, svg: hostIcon(), run: () => post({ action: 'github', id: thread.id }) });
  if (rows.length === 0) return null;
  const id = 'thread-more-' + thread.id;
  return <span className="menu-anchor">
    <button id={id} className="quiet more" title="More" aria-label="More about this thread" aria-haspopup="true" aria-expanded="false" dangerouslySetInnerHTML={{ __html: icons.more }} onClick={() => {
      openMenu({ trigger: id, className: 'thread-menu', entries: () => rows.map((row) => ({ kind: 'action', label: [row.label], svg: row.svg, run: row.run })) });
    }} />
  </span>;
}

/** Stop Claude's run on this PR; every Stop button on the page turns disabled until it ends. */
export function stopClaude(): void {
  ui.stoppingClaude = true;
  for (const stop of document.querySelectorAll<HTMLButtonElement>('#stop-claude, .stop-claude')) stop.disabled = true;
  $('error').textContent = '';
  post({ action: 'stop-claude' });
}

/** Shows the terminal of the conversation working on the thread. */
function terminalButton(): HTMLButtonElement {
  const show = button('', () => post({ action: 'terminal' }), 'icon-button show-terminal');
  show.append(icon(icons.terminal));
  setTip(show, 'Show terminal');
  return show;
}

/** Stop beside a thread's live log, for the run that is answering it. */
function stopButton(): HTMLButtonElement {
  const stop = button('', stopClaude, 'icon-button stop-claude');
  stop.append(icon(icons.stop));
  setTip(stop, 'Stop. The comments it was answering wait for Retry.');
  stop.disabled = ui.stoppingClaude;
  return stop;
}

/** Stop beside a thread's live log that stops the run answering the thread's latest comment and puts the comment back in a box to edit. */
function withdrawButton(thread: Thread): HTMLButtonElement {
  const key = 'withdraw:' + thread.id;
  const stop = button('', () => {
    sending.add(key);
    $('error').textContent = '';
    renderFiles([thread.path]);
    post({ action: 'withdraw', form: key, id: thread.id });
  }, 'icon-button');
  stop.append(icon(icons.stop));
  setTip(stop, received.current?.localMode ? 'Take this comment back to edit it' : 'Stop and take this comment back to edit it');
  stop.disabled = sending.has(key);
  return stop;
}

/** Put a comment taken back into its thread's reply box, or into a new comment box where it was. */
export function restoreComment(restored: NonNullable<ExtensionMessage['restored']>): void {
  sending.delete('withdraw:' + restored.thread);
  const before = restored.scope === 'file' ? prefs.fileComposer?.path : prefs.composer?.path;
  if (!restored.threadRemoved) {
    replies.set(restored.thread, restored.text);
    ui.focusNext = 'reply:' + restored.thread;
  } else if (restored.scope === 'file') {
    prefs.fileComposer = { path: restored.path, text: restored.text };
    ui.focusNext = 'file-composer';
  } else {
    prefs.composer = { path: restored.path, side: restored.side, start: restored.startLine, end: restored.endLine, text: restored.text, target: 'claude' };
    ui.focusNext = 'composer';
  }
  collapsed.set(restored.path, false);
  save();
  renderFiles([before, restored.path]);
}

/** The menu row that replies in the GitHub thread this local thread sits in, else opens the box that posts it on the diff. */
function publishRow(thread: Thread & { readonly source: 'local' }): { readonly label: string; readonly svg: string; readonly run: () => void } {
  const parent = received.current?.github?.find((github) => github.id === thread.linkedTo);
  if (thread.linkedTo !== undefined && thread.scope !== 'pullRequest') {
    return { label: `Reply on ${hostName()}`, svg: hostIcon(), run: () => {
      if (parent === undefined || parent.resolved) {
        if (parent) threadOpen.set(parent.id, true);
        post({ action: 'publish', id: thread.id });
        return;
      }
      if (!replies.get(parent.id)?.trim()) replies.set(parent.id, thread.draft ?? '');
      ui.focusNext = 'reply:' + parent.id;
      save();
      renderFiles([parent.path]);
    } };
  }
  return { label: `Publish to ${hostName()}`, svg: hostIcon(), run: () => { publishing.set(thread.id, thread.draft ?? ''); ui.focusNext = 'publish:' + thread.id; save(); redrawThread(thread); } };
}

/**
 * Ask Claude to write the thread's GitHub comment from `notes`, the form's text: a local thread's Publish form opens with it,
 * a GitHub thread's Reply form gets it in place of the notes.
 */
function draftReply(thread: Thread, notes: string): void {
  const key = 'draft:' + thread.id;
  if (sending.has(key)) return;
  sending.add(key);
  ui.draftStartedAt.set(thread.id, Date.now());
  $('error').textContent = '';
  redrawThread(thread);
  post({ action: thread.source === 'github' ? 'github-draft-reply' : 'draft-reply', form: key, id: thread.id, text: notes });
}

/** Draft reply in a Reply or Publish form; `notes` reads the form's text when clicked. */
function DraftReplyButton({ thread, notes }: { readonly thread: Thread; readonly notes: () => string }): ReactNode {
  const drafting = sending.has('draft:' + thread.id);
  const running = received.current?.claude.running === true;
  return <AgentButton intent="draft" label={drafting ? 'Drafting…' : 'Draft reply'} filled={false} disabled={drafting || running} onClick={() => { draftReply(thread, notes()); }}
    title={running ? 'Claude is working on this PR. Draft when it is done' : `Agent writes the ${hostName()} comment from this text: your notes, or a draft to revise. You edit it before posting`} />;
}

/** While Claude drafts this thread's reply: its steps, how long it has run, and Stop. */
function DraftingLog({ thread }: { readonly thread: Thread }): ReactNode {
  if (!sending.has('draft:' + thread.id)) return null;
  const progress = received.current?.claude.running ? received.current.claude.progress : undefined;
  const controls = el('span', 'step-actions');
  const stop = button('', stopClaude, 'icon-button stop-claude');
  stop.append(icon(icons.stop));
  setTip(stop, 'Stop drafting');
  stop.disabled = ui.stoppingClaude;
  controls.append(stop);
  // A draft runs without tools, so Claude's steps are often empty until it answers.
  return <div className="claude-live drafting">
    <Adopt node={stepLog(progress?.steps.length ? progress.steps : [{ verb: 'Drafting', target: 'reply', done: false }], progress?.startedAt ?? ui.draftStartedAt.get(thread.id), controls)} />
  </div>;
}

/** Edit a local thread's comment and post it on the PR diff, now or into the pending review. */
function PublishForm({ thread, draft }: { readonly thread: Thread & { readonly source: 'local' }; readonly draft: string }): ReactNode {
  const key = 'publish:' + thread.id;
  const cancel = (): void => { publishing.delete(thread.id); previewTabs.delete(key); save(); redrawThread(thread); };
  const send = (pending: boolean): void => {
    const text = publishing.get(thread.id) ?? '';
    if (!text.trim() || sending.has(key)) return;
    sending.add(key);
    ui.sentPending = pending;
    $('error').textContent = '';
    redrawThread(thread);
    post({ action: 'github-publish', form: key, id: thread.id, text, pending });
  };
  const onPullRequest = thread.scope === 'pullRequest';
  const busySending = sending.has(key);
  const reviewing = received.current?.details?.pendingComments !== undefined;
  const notes = (): string => publishing.get(thread.id) ?? '';
  return <>
    <Mount make={() => [githubField(key, draft, `Comment on ${hostName()}`, (value) => { publishing.set(thread.id, value); save(); }, () => { send(!onPullRequest); }, cancel)]} />
    {onPullRequest ? <div className="row actions composer-actions">
      <span className="gap" />
      <Button label="Cancel" className="quiet" onClick={cancel} />
      <DraftReplyButton thread={thread} notes={notes} />
      <Button label={busySending ? 'Sending…' : 'Comment'} className="primary" disabled={busySending} title="Posts in the PR conversation right away. Everyone on the PR sees it." onClick={() => { send(false); }} />
    </div> : <div className="row actions composer-actions">
      {reviewing ? <span className="chip pending" title="New comments go into your pending review.">Review in progress</span> : null}
      <span className="gap" />
      <Button label="Cancel" className="quiet" onClick={cancel} />
      <DraftReplyButton thread={thread} notes={notes} />
      <Button label={busySending && !ui.sentPending ? 'Sending…' : 'Post now'} disabled={busySending || reviewing} onClick={() => { send(false); }}
        title={reviewing ? `You have a review in progress, so ${hostName()} adds new comments to it. Submit the review to publish them.` : `Posts on ${hostName()} right away.`} />
      <Button label={busySending && ui.sentPending ? 'Sending…' : 'Add to pending review'} className="primary" disabled={busySending} title="Goes into your pending review. Nobody sees it until you submit the review." onClick={() => { send(true); }} />
    </div>}
    <DraftingLog thread={thread} />
  </>;
}

/** Commits whose changes are unfolded in their Local thread. */
const openCommits = new Set<string>();
/** Each unfolded commit's changes, `loading` while the extension reads them, or why it could not. */
export const commitDiffs = new Map<string, readonly FileDiff[] | 'loading' | { readonly error: string }>();

/** Redraw the files whose Local threads list a commit. */
export function renderCommitThreads(oid: string): void {
  renderFiles((received.current?.threads ?? []).filter((thread) => thread.commits?.some((commit) => commit.oid === oid)).map((thread) => thread.path));
}

/** The commits Claude made in a local thread; each folds open to its changes, and its hash shows them in the Files tab. Commits GitHub does not list yet are marked as not pushed. */
function ClaudeCommits({ commits, hidden }: { readonly commits: readonly { readonly oid: string; readonly subject: string }[]; readonly hidden: boolean }): ReactNode {
  return <div className="commit-list thread-commits" hidden={hidden}>
    {commits.map((commit) => {
      const open = openCommits.has(commit.oid);
      return <Fragment key={commit.oid}>
        <div className="commit-row">
          <span className={open ? 'chevron' : 'chevron closed'} title={open ? 'Hide the changes' : 'Show the changes here'} onClick={() => {
            if (open) openCommits.delete(commit.oid);
            else {
              openCommits.add(commit.oid);
              if (!Array.isArray(commitDiffs.get(commit.oid))) { commitDiffs.set(commit.oid, 'loading'); post({ action: 'commit-diff', oid: commit.oid }); }
            }
            renderCommitThreads(commit.oid);
          }} />
          <Button label={commit.oid.slice(0, 7)} className="ref" title="Show this commit in the Files tab" onClick={() => { showCommits(commit.oid, commit.oid); }} />
          <span className="text">{commit.subject}</span>
          {isUnpushed(commit.oid) ? <span className="chip">Not pushed</span> : null}
        </div>
        {open ? <CommitPreview diff={commitDiffs.get(commit.oid)} /> : null}
      </Fragment>;
    })}
  </div>;
}

/** A commit's changes as a read-only unified diff, file by file. */
function CommitPreview({ diff }: { readonly diff: readonly FileDiff[] | 'loading' | { readonly error: string } | undefined }): ReactNode {
  if (diff === undefined || diff === 'loading') return <div className="commit-preview"><div className="note muted">Loading changes…</div></div>;
  if (!Array.isArray(diff)) return <div className="commit-preview"><div className="note bad">{'Could not read the changes: ' + (diff as { readonly error: string }).error}</div></div>;
  return <div className="commit-preview">
    {(diff as readonly FileDiff[]).map((file, index) => <div key={index}>
      <div className="preview-file">
        <span className="name">{file.oldPath ? file.oldPath + ' → ' + file.path : file.path}</span><span className="stat-add">{'+' + file.additions}</span><span className="stat-del">{'−' + file.deletions}</span>
      </div>
      {file.binary || !file.hunks.length ? <div className="note muted">{file.binary ? 'Binary file not shown.' : 'No content changes.'}</div> : <table>
        <colgroup><col className="num" /><col className="num" /><col /></colgroup>
        {file.hunks.map((hunk, hunkIndex) => <Fragment key={hunkIndex}>
          <tr className="hunk"><td className="muted" colSpan={3}>{hunk.header}</td></tr>
          {hunk.lines.map((line, lineIndex) => <tr key={lineIndex} className={line.kind === 'context' ? undefined : line.kind}>
            <td className="num">{line.oldLine === undefined ? '' : String(line.oldLine)}</td>
            <td className="num">{line.newLine === undefined ? '' : String(line.newLine)}</td>
            <td className="code" dangerouslySetInnerHTML={{ __html: line.html }} />
          </tr>)}
        </Fragment>)}
      </table>}
    </div>)}
  </div>;
}
