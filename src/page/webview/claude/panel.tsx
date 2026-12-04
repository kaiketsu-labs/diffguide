/** Claude's chip in the header and the agent panel on the page's right: Claude's state, the review, one feed of your messages and Claude's answers, and a box to ask. */
import { type ReactNode, useLayoutEffect, useRef, useState } from 'react';
import { agentFeed, type FeedMessage } from '../../agentFeed.js';
import { icons } from '../../icons.js';
import type { OverviewState } from '../../protocol.js';
import { freshAnswers, watchAnswer } from '../answers.js';
import { Adopt, AgentButton, Mount } from '../bridge.js';
import { nameLine } from '../conversation/message.js';
import { $, button, el, icon, setTip, timeLabel } from '../dom.js';
import { linkCodeRefs } from '../files/refs.js';
import { jump } from '../files/table.js';
import { ConnectButton, ContextButton } from '../header/connect.js';
import { Built, Elapsed, Icon } from '../header/parts.js';
import { notifyHeader } from '../header/store.js';
import { anyMenuOpen, openMenu } from '../Menu.js';
import { folderAndFile, openReviewMenu, reviewStatus, shownRun, startOrStopReview, usageChip } from '../review/review.js';
import { collapsed, received, save, ui } from '../state.js';
import { elapsed, runMotion, stepLog } from '../status.js';
import { textarea } from '../threads/composer.js';
import { avatar, intentLabels, kindLabel, sending, stopClaude } from '../threads/threadBox.js';
import { renderNavThreads } from '../threads/list.js';
import { post } from '../transport.js';
import type { Intent } from '../types.js';

/** Pages this narrow show the open panel over the page, so they start with it folded. Matches the breakpoint in `html.ts`. */
const narrow = matchMedia('(max-width: 1000px)');
/** Whether wide pages show the panel open, as the extension remembers it for every page. */
let rememberedOpen = document.body.dataset['agentPanel'] === 'open';
/** Whether the panel lies open over a narrow page; never remembered. */
let overPage = false;

function applyAgentPanel(): void {
  const open = narrow.matches ? overPage : rememberedOpen;
  document.body.dataset['agentPanel'] = open ? 'open' : 'closed';
  // The Threads panel opens in the same place.
  if (open && document.body.dataset['threadsPanel'] === 'open') {
    document.body.dataset['threadsPanel'] = 'closed';
    renderNavThreads();
  }
  notifyHeader();
}

/** Whether the agent panel is open; folded, it is hidden and the header chip opens it. */
export function agentPanelOpen(): boolean {
  return document.body.dataset['agentPanel'] === 'open';
}

/** Open or fold the agent panel. On a wide page the extension keeps the choice for every page; on a narrow one the panel lies over the page until folded. */
export function showAgentPanel(open: boolean): void {
  if (narrow.matches) overPage = open;
  else {
    rememberedOpen = open;
    post({ action: 'agent-panel', open });
  }
  applyAgentPanel();
}

/** Another page opened or folded the panel. */
export function followAgentPanel(open: boolean): void {
  rememberedOpen = open;
  applyAgentPanel();
}

/** Start narrow pages folded, and fold the panel over a narrow page on Escape or a click on the page. */
export function watchAgentPanel(): void {
  narrow.addEventListener('change', () => { overPage = false; applyAgentPanel(); });
  const foldOverPage = (): void => { if (overPage && narrow.matches && !anyMenuOpen()) showAgentPanel(false); };
  document.addEventListener('pointerdown', (event) => {
    if (event.target instanceof Node && !$('agent-panel').contains(event.target) && !$('claude-chip').contains(event.target)) foldOverPage();
  });
  window.addEventListener('keydown', (event) => { if (event.key === 'Escape') foldOverPage(); });
  applyAgentPanel();
}

/** The message box's form key, which the extension echoes when it took the message or failed. */
export const agentForm = 'agent-message';
/** What the message box holds; unsent, it is never an instruction. */
let draft = '';
/** The thread the message box replies in; undefined asks about the whole PR. */
let scope: string | undefined;
/** Bumped when a sent message empties the box, so its field draws again. */
let sent = 0;

/** Reply in `thread` from the message box, or ask about the whole PR again. */
function pickScope(thread: string | undefined): void {
  scope = thread;
  notifyHeader();
  document.querySelector<HTMLTextAreaElement>('#agent-box textarea')?.focus();
}

/** The extension took the message box's message: empty the box. */
export function agentMessageSent(): void {
  sending.delete(agentForm);
  draft = '';
  sent++;
  notifyHeader();
}

/** The extension's status text without its leading "Claude", which the chip and the panel already name: "Claude idle" reads "Idle". */
function statusText(text: string): string {
  const bare = text.replace(/^Claude(?: · |\s+)/u, '');
  return bare.charAt(0).toUpperCase() + bare.slice(1);
}

/** The chip that sums up Claude's status, with the count of new answers; it opens and folds the panel. */
export function ClaudeChip({ state }: { readonly state: OverviewState }): ReactNode {
  const { claude } = state;
  const progress = claude.running ? claude.progress : undefined;
  const status = statusText(claude.text);
  const fresh = freshAnswers();
  const open = agentPanelOpen();
  const working = claude.running || state.review?.running === true;
  // The chip shows only its icon, so its tooltip names the step or Claude.
  const tip = working && !open ? (claude.running ? status : reviewStatus()) : 'Claude';
  return <span id="claude-anchor" data-tip={tip}>
    <button id="claude-chip" className={'claude-chip' + (working ? ' working' : '') + (open ? ' open' : '')} aria-controls="agent-panel" aria-expanded={open} onClick={() => { showAgentPanel(!open); }}>
      <Icon svg={icons.orb} />
      {/* The open panel shows Claude's state in its head, so the chip stays short beside it. */}
      <span className="chip-text">{open ? 'Claude' : progress === undefined ? claude.running ? status : reviewStatus() ?? (status === 'Idle' ? 'Claude' : status) : <>{status + ' · '}<Elapsed since={progress.startedAt} /></>}</span>
      <span className="chip-new">{fresh.length ? <>{fresh.length}<span className="sr-text"> new</span></> : ''}</span>
    </button>
  </span>;
}

/** The agent panel: Claude's state, the review, the feed and the message box. Folded, it is hidden but stays in the page, so the page can fill it. */
export function AgentPanel({ state }: { readonly state: OverviewState }): ReactNode {
  const { claude } = state;
  const progress = claude.running ? claude.progress : undefined;
  return <>
    <div id="claude-body">
      <div className="claude-head">
        <span id="claude-orb"><Icon svg={icons.orb} /></span><b>Claude</b>
        <span id="claude" className="muted">{statusText(claude.text)}{progress === undefined ? null : <>{' · '}<Elapsed since={progress.startedAt} /></>}</span><span className="gap" />
        <ContextButton claude={claude} />
        <ConnectButton link={claude.link} />
        <MoreButton claude={claude} />
        <button id="agent-fold" className="icon-button" data-tip="Close" aria-label="Close" onClick={() => { showAgentPanel(false); }}><Icon svg={icons.close} /></button>
      </div>
      <ReviewCard review={state.review} />
      <Feed state={state} />
      <MessageBox state={state} />
    </div>
  </>;
}

/**
 * The review in the panel. Its head holds Review and the reviewer menu, and for a run also fold and, once it ended, dismiss.
 * The head is drawn here, not in review.ts, so its menu survives the body being rebuilt on every step of a run.
 */
function ReviewCard({ review }: { readonly review: OverviewState['review'] }): ReactNode {
  const run = shownRun(review);
  const running = review?.running === true;
  const folded = run !== undefined && collapsed.get('claude-review') === true;
  const findings = review?.result?.findings.length;
  const tip = running ? 'Stop the review' : run ? 'Rerun the review' : undefined;
  return <section id="agent-review-card" className={'thread review review-card' + (run ? ' review-live' : '')} hidden={review === undefined}>
    <div className="strip">
      <Adopt node={kindLabel('review')} />
      {run === undefined
        ? <span className="muted">{findings === undefined ? 'Not run yet' : findings === 0 ? 'No findings' : findings + (findings === 1 ? ' finding' : ' findings')}</span>
        : <span className="title">{running ? 'Reviewing' : review?.error === 'Stopped.' ? 'Stopped' : 'Failed'}</span>}
      <span className="gap" />
      {run === undefined ? null : running ? <Elapsed since={run.startedAt} /> : <span className="time">{elapsed(run.startedAt, run.endedAt)}</span>}
      {run?.usage === undefined ? null : <Built as="span" className="usage" version={JSON.stringify(run.usage)} make={() => [usageChip(run.usage!)]} />}
      <span className="menu-anchor split">
        <button id="agent-review" className="agent small" data-tip={tip} aria-label={tip} onClick={startOrStopReview}>
          <Icon svg={running ? icons.stop : run ? icons.sync : icons.search} />{run ? null : findings === undefined ? 'Review' : 'Rerun'}
        </button>
        <button id="review-pick" className="agent small split-menu" aria-label="Choose reviewers" aria-haspopup="true" aria-expanded="false" onClick={openReviewMenu}><Icon svg={icons.chevronDown} /></button>
      </span>
      {run === undefined ? null : <button id="review-fold" className="icon-button" data-tip={folded ? 'Show' : 'Fold'} aria-label={folded ? 'Show' : 'Fold'} aria-expanded={!folded}
        onClick={() => { collapsed.set('claude-review', !folded); save(); notifyHeader(); }}><Icon svg={icons.chevronDown} /></button>}
      {run === undefined || running ? null : <button id="review-drop" className="icon-button" data-tip="Dismiss" aria-label="Dismiss" onClick={() => { post({ action: 'review-drop' }); }}><Icon svg={icons.close} /></button>}
    </div>
    <div id="claude-review" hidden={folded} />
  </section>;
}

/** The ··· menu of the panel's rarer actions: Retry the comments Claude skipped, and Stop its run. Hidden when neither applies. */
function MoreButton({ claude }: { readonly claude: OverviewState['claude'] }): ReactNode {
  const rows = [
    ...claude.retry ? [{ kind: 'action' as const, label: ['Retry'], svg: icons.sync, run: () => { post({ action: 'retry' }); } }] : [],
    ...claude.running && !ui.stoppingClaude ? [{ kind: 'action' as const, label: ['Stop'], svg: icons.stop, run: stopClaude }] : [],
  ];
  return <span className="menu-anchor" hidden={rows.length === 0}>
    <button id="agent-more" className="icon-button" data-tip="More" aria-label="More" aria-haspopup="true" aria-expanded="false"
      onClick={() => { openMenu({ trigger: 'agent-more', className: 'agent-more-menu', entries: () => rows }); }}><Icon svg={icons.more} /></button>
  </span>;
}

/** Your messages and Claude's answers from every thread, oldest first, with Claude's live steps and Stop at the end. It stays at its end while you are there. */
function Feed({ state }: { readonly state: OverviewState }): ReactNode {
  const { claude } = state;
  const progress = claude.running ? claude.progress : undefined;
  const feed = agentFeed(state.threads);
  const scroller = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  useLayoutEffect(() => {
    const node = scroller.current;
    if (node && atEnd.current) node.scrollTop = node.scrollHeight;
  });
  return <div id="agent-feed" className="agent-feed" ref={scroller} onScroll={(event) => {
    const node = event.currentTarget;
    atEnd.current = node.scrollHeight - node.scrollTop - node.clientHeight < 24;
  }}>
    {feed.length === 0 ? <p className="muted agent-empty">Ask Claude about this PR, or pick a line and comment on it.</p> : null}
    {feed.map((message, index) => {
      const before = feed[index - 1];
      const thread = state.threads.find((candidate) => candidate.id === message.thread);
      const last = thread?.messages.at(-1)?.createdAt === message.createdAt;
      return <FeedEntry key={message.thread + ':' + message.createdAt + ':' + message.author} message={message} showFrom={before?.thread !== message.thread}
        watch={last && thread?.newAnswer !== undefined ? thread : undefined} />;
    })}
    <Built as="div" id="claude-log" version={JSON.stringify(progress === undefined ? null : [progress.startedAt, progress.steps, ui.stoppingClaude])} make={() => {
      if (progress === undefined) return [];
      const controls = el('span', 'step-actions');
      const stop = button('', stopClaude, 'icon-button stop-claude');
      stop.id = 'stop-claude';
      stop.disabled = ui.stoppingClaude;
      stop.append(icon(icons.stop));
      setTip(stop, 'Stop. The comments it was answering wait for Retry.');
      controls.append(stop);
      return [stepLog(progress.steps, progress.startedAt, controls, runMotion(progress))];
    }} />
  </div>;
}

/** One message of the feed; it names its thread's line when the message before came from another thread, and a click on it makes the box reply in that thread. */
function FeedEntry({ message, showFrom, watch }: { readonly message: FeedMessage; readonly showFrom: boolean; readonly watch: { readonly id: string; readonly newAnswer?: string } | undefined }): ReactNode {
  const fromAgent = message.author === 'claude';
  const place = showFrom ? message.from : undefined;
  const from = place === undefined ? undefined : button('on ', () => { showThread(message.thread); }, 'agent-from');
  if (from && place !== undefined) { from.append(...folderAndFile(place, 'agent-from')); setTip(from, place + ' · Show in the page'); }
  const parts = [...message.intent === undefined ? [] : [intentLabels[message.intent]], ...from ? [from] : [], ...timeLabel(message.createdAt)];
  const links = (node: HTMLElement | null): void => { if (node) linkCodeRefs(node); };
  return <div className={'msg agent-msg' + (fromAgent ? ' from-agent' : '') + (scope === message.thread ? ' picked' : '')} data-thread={message.thread}
    ref={(node: HTMLDivElement | null) => { if (node && watch) watchAnswer(node, watch); }}
    onClick={(event) => { if (!(event.target instanceof Element && event.target.closest('a, button'))) pickScope(message.thread); }}>
    <Adopt node={nameLine(avatar(message, fromAgent ? 'Claude' : 'You'), undefined, parts, { agent: fromAgent })} />
    <div className="msg-main"><div className="msg-text" ref={links} dangerouslySetInnerHTML={{ __html: message.html }} /></div>
  </div>;
}

/** Scroll the page to a thread of the feed. */
function showThread(id: string): void {
  const thread = received.current?.threads.find((candidate) => candidate.id === id);
  if (thread) jump({ ...thread, source: 'local' });
}

/** The box to ask Claude: about the whole PR, or in the thread picked in the feed; Implement asks for a change, Ask only for an answer. */
function MessageBox({ state }: { readonly state: OverviewState }): ReactNode {
  const [text, setText] = useState(draft);
  const picked = scope === undefined ? undefined : state.threads.find((thread) => thread.id === scope);
  // A resolved or archived thread takes no replies, so the box falls back to the whole PR.
  const thread = picked && !picked.resolved && !picked.archived ? picked : undefined;
  // Local changes have no PR to ask about, so there the box only replies in threads.
  const wholePullRequest = thread === undefined && state.localMode !== true;
  const busy = sending.has(agentForm);
  const send = (intent: Intent): void => {
    const value = draft.trim();
    // A thread already holds its request, so Implement may go there without a note.
    if (busy || (!value && !(thread && intent === 'implement')) || (!thread && !wholePullRequest)) return;
    sending.add(agentForm);
    $('error').textContent = '';
    post(thread ? { action: 'reply', form: agentForm, id: thread.id, text: value, intent } : { action: 'pr-comment', form: agentForm, text: value, intent });
    notifyHeader();
  };
  const placeholder = thread ? 'Reply in this thread' : wholePullRequest ? 'Ask about this PR, or ask for a change' : 'Pick a message above to reply in its thread';
  const empty = !text.trim();
  return <div id="agent-box" className="agent-box">
    <Mount key={sent + ':' + (thread?.id ?? '') + ':' + String(wholePullRequest)} make={() => {
      const area = textarea(agentForm, draft, placeholder, (value) => { draft = value; setText(value); }, () => { send('ask'); }, () => { pickScope(undefined); });
      area.disabled = !thread && !wholePullRequest;
      return [area];
    }} />
    <div className="row agent-box-actions">
      <button id="agent-scope" className="agent-scope" disabled={thread === undefined} data-tip={thread ? 'Ask about the whole PR instead' : undefined}
        onClick={() => { pickScope(undefined); }}>
        <Icon svg={thread ? icons.comment : icons.pullRequest} /><span>{thread ? thread.location : wholePullRequest ? 'Whole PR' : 'No thread picked'}</span>{thread ? <Icon svg={icons.close} /> : null}
      </button>
      <span className="gap" />
      <AgentButton intent="implement" label="Implement" title={thread ? 'Agent changes the code. Without a note, it implements what the thread discussed' : 'Agent changes the code'}
        disabled={busy || (!thread && (!wholePullRequest || empty))} onClick={() => { send('implement'); }} />
      <AgentButton intent="ask" label={busy ? 'Sending…' : 'Ask'} title="Agent answers without editing" disabled={busy || empty || (!thread && !wholePullRequest)} onClick={() => { send('ask'); }} />
    </div>
  </div>;
}
