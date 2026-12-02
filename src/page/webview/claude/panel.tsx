/** Claude's chip in the header and its menu: state, live steps, review and new answers. */
import type { ReactNode } from 'react';
import { icons } from '../../icons.js';
import type { OverviewState } from '../../protocol.js';
import { freshAnswers, showAnswer } from '../answers.js';
import { $, relativeTime } from '../dom.js';
import { ConnectButton, ContextButton } from '../header/connect.js';
import { Built, Elapsed, Icon } from '../header/parts.js';
import { keptPanel } from '../Menu.js';
import { openReviewMenu, reviewStatus, startOrStopReview } from '../review/review.js';
import { ui } from '../state.js';
import { runMotion, stepLog } from '../status.js';
import { stopClaude } from '../threads/threadBox.js';
import { post } from '../transport.js';

/** Claude's menu under its chip; it stays in the page so the page can fill it while closed. */
let showClaudeMenu: ((open?: boolean) => void) | undefined;

export function toggleClaudeMenu(): void {
  showClaudeMenu ??= keptPanel({ trigger: 'claude-chip', node: $('claude-menu'), focus: false });
  showClaudeMenu();
}

export function closeClaudeMenu(): void {
  showClaudeMenu?.(false);
}

/** The extension's status text without its leading "Claude", which the chip and the menu already name: "Claude idle" reads "Idle". */
function statusText(text: string): string {
  const bare = text.replace(/^Claude(?: · |\s+)/u, '');
  return bare.charAt(0).toUpperCase() + bare.slice(1);
}

/** The chip that sums up Claude's status, with the count of new answers, and the menu under it. */
export function ClaudeChip({ state }: { readonly state: OverviewState }): ReactNode {
  const { claude } = state;
  const progress = claude.running ? claude.progress : undefined;
  const status = statusText(claude.text);
  const fresh = freshAnswers();
  return <span id="claude-anchor" className="menu-anchor">
    <button id="claude-chip" className={'claude-chip' + (claude.running || state.review?.running === true ? ' working' : '')} aria-haspopup="true" aria-expanded="false" onClick={toggleClaudeMenu}>
      <Icon svg={icons.orb} />
      <span className="chip-text">{progress === undefined ? claude.running ? status : reviewStatus() ?? (status === 'Idle' ? 'Claude' : status) : <>{status + ' · '}<Elapsed since={progress.startedAt} /></>}</span>
      <span className="chip-new">{fresh.length ? fresh.length + ' new' : ''}</span>
      <Icon svg={icons.caret} />
    </button>
    <div id="claude-menu" className="picker toolbar-menu claude-menu" hidden>
      <div id="claude-body">
        <div className="claude-head">
          <span id="claude-orb"><Icon svg={icons.orb} /></span><b>Claude</b><span id="claude" className="muted">{status}</span><span className="gap" />
          <ContextButton claude={claude} />
          <ConnectButton link={claude.link} />
        </div>
        <Built as="div" id="claude-log" version={JSON.stringify(progress === undefined ? null : [progress.startedAt, progress.steps])}
          make={() => progress === undefined ? [] : [stepLog(progress.steps, progress.startedAt, undefined, runMotion(progress))]} />
        <div id="claude-review" />
        <div className="row claude-actions">
          <span id="review-tools" className="review-tools" hidden={state.review === undefined}>
            <span className="menu-anchor split">
              <button id="agent-review" className="agent small" onClick={startOrStopReview}>
                <Icon svg={state.review?.running ? icons.stop : icons.agentReview} />{state.review?.running ? 'Stop review' : state.review?.result ? 'Rerun review' : 'Review'}
              </button>
              <button id="review-pick" className="agent small split-menu" aria-label="Choose reviewers" aria-haspopup="true" aria-expanded="false" onClick={openReviewMenu}><Icon svg={icons.chevronDown} /></button>
            </span>
          </span>
          <span className="gap" />
          <button id="retry" className="small" hidden={!claude.retry} onClick={() => { post({ action: 'retry' }); }}><Icon svg={icons.sync} />Retry</button>
          {claude.running ? <button id="stop-claude" className="small" data-tip="Stop. The comments it was answering wait for Retry." disabled={ui.stoppingClaude} onClick={stopClaude}><Icon svg={icons.stop} />Stop</button> : null}
        </div>
        <div id="claude-answers" hidden={fresh.length === 0}>
          {fresh.length === 0 ? null : <div className="answers-head">New answers</div>}
          {fresh.slice(0, 5).map((thread) => <button key={thread.id} className="answer-row" title={thread.location} onClick={() => { showAnswer(thread); }}>
            <span className="text">{thread.title ?? thread.text}</span><span className="muted">{relativeTime(thread.newAnswer ?? '')}</span>
          </button>)}
          {fresh.length > 5 ? <div className="muted picker-note">{'+' + (fresh.length - 5) + ' more in the Claude answers view'}</div> : null}
        </div>
      </div>
    </div>
  </span>;
}
