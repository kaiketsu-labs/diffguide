/** The merge status button and the menu under it: what blocks merging, reviews, checks, the merge form and what else you can do with the PR. */
import { type ReactNode, useLayoutEffect, useRef, useState } from 'react';
import { icons } from '../../icons.js';
import type { OverviewState, PageMessage } from '../../protocol.js';
import { isWriter } from '../conversation/comment.js';
import { $, detailsLoading, labels } from '../dom.js';
import { askInMenu, askInline } from '../menus.js';
import { hostName, ui } from '../state.js';
import { changePullRequest } from '../status.js';
import { post } from '../transport.js';
import { clickMerge, closeMergeForm, mergeBlocked, mergeChecklist, mergeSummary, methodLabels, openMergeFormState, openMethodMenu, openUpdateMenu, toggleMergeMenu, updateMethods } from './merge.js';
import { AnswerForm, AskRow, Icon, Labeled, Placeholders, StateIcon, StatusRow, ToolButton } from './parts.js';
import { mergeStatus } from './pullRequest.js';
import { notifyHeader } from './store.js';

/** The status button beside the tabs and the merge menu it opens; the menu stays in the page so the page can fill it while closed. */
export function MergeStatus({ state }: { readonly state: OverviewState }): ReactNode {
  const status = mergeStatus(state);
  return <>
    <button id="status-button" className="head-status" aria-haspopup="true" aria-expanded="false" aria-controls="merge-menu" hidden={status === undefined}
      {...status === undefined ? {} : { 'data-tone': status.tone, title: status.who }} onClick={() => { toggleMergeMenu(); }}>
      {status === undefined ? null : <><span className="status-text">{status.label}</span><Icon svg={icons.caret} /></>}
    </button>
    <div id="merge-menu" className="picker toolbar-menu merge-menu" hidden><MergeBody state={state} /></div>
  </>;
}

function MergeBody({ state }: { readonly state: OverviewState }): ReactNode {
  const { details, conversation } = state;
  const merge = conversation?.merge;
  const draft = details !== undefined && details.open && details.draft;
  const queued = merge?.queuePosition !== undefined;
  const merging = details !== undefined && details.open && !draft && conversation !== undefined;
  const loading = detailsLoading(state);
  const summary = merging ? mergeSummary(details, conversation) : undefined;
  const checklist = merging ? mergeChecklist(details, conversation) : [];
  const reviewers = merging ? details.reviewers : [];
  const awaiting = conversation?.awaitingApproval.length ?? 0;
  return <>
    <div id="merge-summary" className={'merge-summary ' + (summary?.tone ?? '')} hidden={summary === undefined}>
      {summary === undefined ? null : <>
        <span className="mark"><Icon svg={summary.tone === 'ok' ? icons.check : summary.tone === 'bad' ? icons.close : icons.dot} /></span>
        <div><b>{summary.title}</b><span className="muted">{summary.reason}</span></div>
      </>}
    </div>
    <ul id="merge-status" className="merge-status">
      {checklist.map((row) => <li key={row.text}><StateIcon shape={row.shape} tone={row.tone} /><span>{row.text}</span></li>)}
      {details === undefined && loading ? <><li><Placeholders widths={[55]} /></li><li><Placeholders widths={[40]} /></li></> : null}
    </ul>
    <div id="reviews-head" className="merge-section-head" hidden={reviewers.length === 0}>
      <span>Reviews</span><span id="reviews-count" className="muted">{reviewers.filter((reviewer) => reviewer.state === 'approved').length + ' of ' + reviewers.length + ' approved'}</span>
    </div>
    <ul id="merge-reviews">{reviewers.map((reviewer) => <StatusRow key={reviewer.name} state={reviewer.state} name={reviewer.name} />)}</ul>
    <div id="awaiting" className="row awaiting" hidden={awaiting === 0}>
      <span className="wait gap" id="awaiting-note">{awaiting + (awaiting === 1 ? ' workflow waits' : ' workflows wait') + ' for approval to run.'}</span>
      <span className="menu-anchor"><button id="approve-runs" className="small" data-pr-action="" disabled={ui.busy} aria-haspopup="true" aria-expanded="false" onClick={() => {
        askInMenu('approve-runs', 'Run ' + (awaiting === 1 ? 'the workflow' : awaiting + ' workflows') + ' from this fork? It runs code the fork\'s author wrote. Review changes to workflow files first.',
          'Approve and run', () => changePullRequest({ action: 'approve-runs' }));
      }}><Icon svg={icons.check} />Approve and run</button></span>
    </div>
    <Checks state={state} />
    <UpdateRow state={state} />
    <MergeForm />
    <MergeRow state={state} loading={loading} />
    <div className="row" id="auto-row" hidden={merge?.autoMerge === undefined || details?.open !== true}>
      <span id="auto-note" className="muted gap">{merge?.autoMerge === undefined ? '' : 'Auto-merge is on: ' + methodLabels[merge.autoMerge.method].toLowerCase() + ' when all requirements are met. Enabled by ' + merge.autoMerge.enabledBy + '.'}</span>
      <button id="auto-merge-off" className="small" data-pr-action="" disabled={ui.busy} hidden={merge?.canDisableAutoMerge !== true} onClick={() => { changePullRequest({ action: 'auto-merge-off' }); }}><Icon svg={icons.close} />Disable auto-merge</button>
    </div>
    <div className="row" id="queue-row" hidden={!queued || details?.open !== true}>
      <span id="queue-note" className="muted gap">{queued ? 'Queued to merge, position ' + merge.queuePosition + '.' : ''}</span>
      <button id="dequeue" className="small" data-pr-action="" disabled={ui.busy} onClick={() => { changePullRequest({ action: 'dequeue' }); }}><Icon svg={icons.close} />Remove from queue</button>
    </div>
    <p id="mergeable" className="muted">{draft ? 'Mark it ready for review before merging.' : details !== undefined && !details.open && !details.merged ? 'Closed without merging.' : ''}</p>
    <Conflicts state={state} />
    <StateActions state={state} />
  </>;
}

/** The checks, worst first, with their count and bar; the list fades its bottom edge while more rows wait below it. */
function Checks({ state }: { readonly state: OverviewState }): ReactNode {
  const { details } = state;
  const list = useRef<HTMLUListElement>(null);
  const [more, setMore] = useState(false);
  const fade = (): void => {
    const node = list.current;
    if (node) setMore(node.scrollTop + node.clientHeight < node.scrollHeight - 1);
  };
  useLayoutEffect(fade);
  const extras = new Map((state.conversation?.checks ?? []).map((check) => [check.name, check]));
  const rank = { failure: 0, pending: 1, success: 2, neutral: 3 } as const;
  const ordered = details === undefined ? [] : [...details.checks].sort((left, right) => rank[left.state] - rank[right.state]);
  const passed = ordered.filter((check) => check.state === 'success').length;
  return <>
    <div id="checks-head" className="merge-section-head" hidden={ordered.length === 0}><span>Checks</span><span id="checks-count" className="muted">{passed + ' of ' + ordered.length + ' passed'}</span></div>
    <div id="checks-bar" className="checks-bar">{ordered.map((check, index) => <i key={index} className={labels[check.state][1]} />)}</div>
    <ul id="checks" ref={list} className={more ? 'more' : ''} onScroll={fade}>
      {ordered.map((check) => {
        const extra = extras.get(check.name);
        const runId = extra?.runId;
        const tools: ReactNode[] = [];
        if (extra?.required) tools.push(<span key="required" className="required">Required</span>);
        if (check.state === 'failure' && runId !== undefined && isWriter(state.conversation)) {
          tools.push(<ToolButton key="rerun" svg={icons.sync} tip="Re-run failed jobs" busy={ui.busy} onClick={() => { changePullRequest({ action: 'rerun', run: runId }); }} />);
        }
        return <StatusRow key={check.name} state={check.state} name={check.name} url={check.url} tools={tools} />;
      })}
      {details !== undefined && ordered.length === 0 ? <li className="muted">No checks.</li> : null}
      {details === undefined && detailsLoading(state) ? <li><Placeholders widths={[60]} /></li> : null}
    </ul>
  </>;
}

function UpdateRow({ state }: { readonly state: OverviewState }): ReactNode {
  const { details } = state;
  const merge = state.conversation?.merge;
  const [only, ...more] = updateMethods();
  return <div className="row" id="update-row" hidden={details === undefined || !details.open || details.draft || merge?.state !== 'behind' || !merge.canUpdateBranch}>
    <span className="muted gap">The branch is behind the base branch.</span>
    <span className="menu-anchor"><button id="update-branch" className="small" data-pr-action="" disabled={ui.busy} aria-haspopup={more.length > 0} aria-expanded="false" onClick={openUpdateMenu}>
      <Icon svg={icons.sync} />{only !== undefined && more.length === 0 ? 'Update with ' + only : 'Update branch'}
    </button></span>
  </div>;
}

/** The commit's title and message, once the merge button has opened them. */
function MergeForm(): ReactNode {
  const form = openMergeFormState();
  return <div id="merge-form" hidden={form === undefined || ui.mergeMethod === 'rebase'}>
    <input key={form?.openedAt} id="merge-headline" type="text" aria-label="Commit title" defaultValue={form?.headline ?? ''} />
    <textarea key={form?.openedAt} id="merge-body" aria-label="Commit message" defaultValue={form?.body ?? ''} />
  </div>;
}

/** The merge row's buttons, as the open form and the merge state allow; the clicked button turns into the form's confirm button. */
function MergeRow({ state, loading }: { readonly state: OverviewState; readonly loading: boolean }): ReactNode {
  const { details } = state;
  const merge = state.conversation?.merge;
  const form = openMergeFormState();
  const draft = details !== undefined && details.open && details.draft;
  const hidden = details !== undefined && (!details.open || draft || details.mergeMethods.length === 0 || merge?.queuePosition !== undefined);
  return <div className="row" id="merge-row" hidden={hidden}>
    <span className="menu-anchor" hidden={loading}>
      <button id="method" className="range-button" aria-label="Merge method" aria-haspopup="true" aria-expanded="false" onClick={openMethodMenu}>
        <span className="range-text" id="method-text">{methodLabels[ui.mergeMethod]}</span><Icon svg={icons.chevronDown} />
      </button>
    </span>
    <label className="merge-delete" id="merge-delete-label" hidden={form?.auto !== false || details?.branchDeletable !== true}><input key={form?.openedAt} type="checkbox" id="merge-delete" />Delete branch</label>
    <span className="gap" />
    <button id="merge-cancel" className="quiet" hidden={form === undefined} onClick={closeMergeForm}><Icon svg={icons.close} />Cancel</button>
    <button id="merge" className={form?.auto === false ? 'primary' : ''} hidden={form?.auto === true} disabled={mergeBlocked(state)} title={merge?.mergeQueue ? 'Adds the PR to the merge queue.' : ''} onClick={() => {
      if (merge?.mergeQueue) changePullRequest({ action: 'enqueue' });
      else clickMerge(false);
    }}><Labeled label={form?.auto === false ? 'Confirm merge' : merge?.mergeQueue ? 'Merge when ready' : 'Merge'} /></button>
    <button id="auto-merge" className={form?.auto ? '' : 'quiet'} data-pr-action="" disabled={ui.busy}
      hidden={form ? !form.auto : !merge?.canEnableAutoMerge || merge.autoMerge !== undefined || merge.state === 'clean' || merge.mergeQueue} onClick={() => { clickMerge(true); }}>
      <Labeled label={form?.auto ? 'Confirm auto-merge' : 'Enable auto-merge'} />
    </button>
  </div>;
}

/** The state `Fix conflicts` was sent on; the button waits until the extension sends the next one. */
let sentOn: OverviewState | undefined;

/** Conflicts you can have Claude fix, and Claude's question while it fixes them. */
function Conflicts({ state }: { readonly state: OverviewState }): ReactNode {
  const { details, claude } = state;
  // On your own checkout, the agent fixes conflicts in the conversation you connected, so the page has no Fix conflicts button.
  const conflicted = details !== undefined && details.open && details.mergeable === 'no' && details.canEdit && claude.link === undefined;
  const question = conflicted && !claude.running ? state.conflictQuestion : undefined;
  const fixing = claude.fixingConflicts;
  return <>
    <div className="row" id="conflict-row" hidden={!conflicted || question !== undefined}>
      <span id="conflict-note" className={fixing === undefined ? 'muted' : 'chip agent working'} title={fixing ?? ''}>{fixing === undefined ? null : <span>{fixing}</span>}</span>
      <button id="fix-conflicts" className="agent" title="Claude merges the base branch, resolves the conflicts and pushes." disabled={claude.running || sentOn === state} onClick={() => {
        sentOn = state;
        $('error').textContent = '';
        post({ action: 'fix-conflicts' });
        notifyHeader();
      }}><Icon svg={icons.agentFix} />Fix conflicts</button>
    </div>
    <div id="conflict-ask" className="thread analysis" hidden={question === undefined}>
      <AnswerForm id="conflict" title="Claude needs your input" question={question ?? ''} placeholder="Your answer, such as 4 attempts and a 200 ms first delay" sendLabel="Fix conflicts"
        onSend={(text) => { $('error').textContent = ''; post({ action: 'fix-conflicts', text }); }} onCancel={() => { post({ action: 'dismiss-conflict-question' }); }} />
    </div>
  </>;
}

/** What else you can do with the PR now: mark it ready, reopen it, delete or restore its branch, revert it. */
function StateActions({ state }: { readonly state: OverviewState }): ReactNode {
  const { details } = state;
  const merge = state.conversation?.merge;
  if (details === undefined) return <div className="row state-actions" id="state-actions" />;
  const draft = details.open && details.draft;
  const number = state.number === undefined ? 'this PR' : '#' + state.number;
  const action = (label: string, message: PageMessage, className: string, question?: string): ReactNode => (
    <button key={label} className={className} data-pr-action="" disabled={ui.busy} onClick={() => {
      if (question === undefined) changePullRequest(message);
      else askInline({ key: 'state', question, label, send: () => { changePullRequest(message); }, redraw: notifyHeader });
    }}><Labeled label={label} /></button>
  );
  return <div className="row state-actions" id="state-actions">
    {ui.asking?.key === 'state' ? <AskRow ask={ui.asking} /> : <>
      {details.canEdit && draft ? action('Ready for review', { action: 'draft', draft: false }, 'primary') : null}
      {details.canEdit && !details.open && !details.merged ? action('Reopen', { action: 'reopen' }, 'quiet') : null}
      {details.merged && details.branchDeletable && merge?.headDeleted !== true ? action('Delete branch', { action: 'delete-branch' }, '', 'Delete the branch ' + state.headBranch + ` on ${hostName()}?`) : null}
      {!details.open && details.canEdit && merge?.headDeleted === true ? action('Restore branch', { action: 'restore-branch' }, '') : null}
      {details.merged && details.canEdit ? action('Revert', { action: 'revert' }, '', 'Open a PR that reverts ' + number + `? ${hostName()} creates a branch with a revert commit.`) : null}
    </>}
  </div>;
}
