/** The page header: the PR's number, title, branches and size, and the toolbar with Push, Claude's chip, Merge, Finish review and More. */
import { type ReactNode, useLayoutEffect, useRef, useState } from 'react';
import { icons } from '../../icons.js';
import type { OverviewState } from '../../protocol.js';
import { ClaudeChip } from '../claude/panel.js';
import { FinishReview } from '../review/FinishReview.js';
import { hostIcon, received, ui } from '../state.js';
import { changePullRequest } from '../status.js';
import { post } from '../transport.js';
import { PushSplit, openPageMenu } from './actions.js';
import { mergeReady, toggleMergeMenu } from './merge.js';
import { Icon, Labeled } from './parts.js';
import { MergeStatus } from './MergeMenu.js';
import { ThreadsButton } from '../threads/list.js';
import { closeTitleForm, copyValue, editTitle, titleEditing } from './pullRequest.js';
import { BaseRef } from './reviewers.js';

/** A chip showing `text` that copies `value`; `what` names the value in its tooltip and error. */
function CopyRef({ text, value, what }: { readonly text: string; readonly value: string; readonly what: string }): ReactNode {
  const [copied, setCopied] = useState(false);
  return <button className={copied ? 'ref copied' : 'ref'} title={'Copy ' + what} onClick={() => { copyValue(value, what, () => { setCopied(true); setTimeout(() => { setCopied(false); }, 1500); }); }}>
    <span className="ref-text">{text}</span><Icon svg={icons.copy} className="copy" /><Icon svg={icons.check} className="done" />
  </button>;
}

/** A branch name that copies itself, like GitHub's. */
const BranchRef = ({ name }: { readonly name: string }): ReactNode => <CopyRef text={name} value={name} what="branch name" />;

function TitleForm({ title }: { readonly title: string }): ReactNode {
  const input = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => { input.current?.focus(); input.current?.select(); }, []);
  const submit = (): void => {
    const field = input.current;
    if (!field) return;
    if (!field.value.trim()) { field.focus(); return; }
    changePullRequest({ action: 'edit-title', title: field.value });
  };
  return <span id="title-form" className="title-form">
    <input ref={input} type="text" maxLength={256} aria-label="Title" defaultValue={title} onKeyDown={(event) => {
      if (event.key === 'Enter') { event.preventDefault(); submit(); } else if (event.key === 'Escape') closeTitleForm();
    }} />
    <button className="quiet" onClick={closeTitleForm}><Labeled label="Cancel" /></button>
    <button className="primary" data-pr-action="" disabled={ui.busy} onClick={submit}><Labeled label="Save" /></button>
  </span>;
}

function Byline({ state }: { readonly state: OverviewState }): ReactNode {
  if (state.localMode && !state.headBranch) return <>Files in this folder, outside Git</>;
  if (state.localMode) {
    const pullRequest = state.branchPullRequest;
    return <>{'on '}<BranchRef name={state.headBranch} />
      {pullRequest === undefined ? null : <button className="small pr-chip" data-tip={'Review #' + pullRequest.number + ' ' + pullRequest.title + ' in this tab'} onClick={() => { post({ action: 'open-pr' }); }}>
        <Icon svg={hostIcon()} />{'PR #' + pullRequest.number}
      </button>}
    </>;
  }
  const canChangeBase = state.details?.canEdit === true && state.details.open;
  return <><BranchRef name={state.headBranch} /><span className="to">→</span>{canChangeBase ? <BaseRef><BranchRef name={state.baseBranch} /></BaseRef> : <BranchRef name={state.baseBranch} />}</>;
}

/** "+312 −48" for a PR, the count of changed files on the local page. */
function Facts({ state }: { readonly state: OverviewState }): ReactNode {
  if (state.localMode) {
    const changed = received.files?.filter((file) => file.change !== 'unchanged').length;
    return changed === undefined ? null : <>{changed + (changed === 1 ? ' file' : ' files')}</>;
  }
  return state.changes ? <><span className="stat-add">{'+' + state.changes.additions}</span>{' '}<span className="stat-del">{'−' + state.changes.deletions}</span></> : null;
}

/** The PR's number and branch, in the tab row once the header folds into it on scroll; a click scrolls back to the full header. */
export function CompactRef({ state }: { readonly state: OverviewState }): ReactNode {
  const title = state.heading ?? state.title;
  return <button id="compact-ref-button" className="compact-ref-button" aria-label={title + ', back to top'} onClick={() => { window.scrollTo({ top: 0 }); }}>
    {state.number === undefined ? null : <span className="compact-number">{'#' + state.number}</span>}
    {state.headBranch ? <span className="compact-branch">{state.headBranch}</span> : null}
    <span className="jump-tip" aria-hidden="true"><Icon svg={icons.arrowUp} />Jump to top</span>
  </button>;
}

export function Head({ state }: { readonly state: OverviewState }): ReactNode {
  const canEdit = state.details?.canEdit === true;
  const editing = titleEditing();
  const ready = mergeReady(state);
  return <>
    <span className="title-row">
      <span id="number">{state.number === undefined ? null : <CopyRef text={'#' + state.number} value={state.url} what="link to the pull request" />}</span>
      <h1 id="title" className={canEdit ? 'editable' : ''} hidden={editing} onClick={() => { if (canEdit && !editing) editTitle(); }}>{state.heading ?? state.title}</h1>
      {editing ? <TitleForm title={state.details?.title ?? state.title} /> : null}
      <button id="edit-title" className="icon-button" data-pr-action="" disabled={ui.busy} data-tip="Edit title" aria-label="Edit title" hidden={!canEdit || editing} onClick={editTitle}><Icon svg={icons.edit} /></button>
    </span>
    <span id="byline" className="row muted byline"><Byline state={state} /></span>
    <span id="facts" className="muted facts"><Facts state={state} /></span>
    <span id="head-gap" className="gap" />
    <span className="toolbar">
      <span id="status-anchor" className="menu-anchor pr-only"><MergeStatus state={state} /></span>
      <PushSplit state={state} />
      <button id="merge-head" className={ready ? 'small pr-only primary' : 'small pr-only'} data-pr-action="" disabled={ui.busy} hidden={!ready} onClick={() => { toggleMergeMenu(true); }}>Merge</button>
      <FinishReview state={state} />
      <span className="menu-anchor"><button id="page-menu-button" className="icon-button" data-tip="More" aria-label="More" aria-haspopup="true" aria-expanded="false" onClick={openPageMenu}><Icon svg={icons.more} /></button></span>
      <span className="divider" />
      <ThreadsButton />
      <ClaudeChip state={state} />
    </span>
  </>;
}
