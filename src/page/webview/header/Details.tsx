/** What the Conversation tab shows besides the conversation: the description, linked changes, and the rail of reviewers, assignees, labels, milestone and issues. */
import { type CSSProperties, Fragment, type ReactNode, useLayoutEffect, useRef } from 'react';
import { icons } from '../../icons.js';
import type { OverviewState, PickTarget } from '../../protocol.js';
import { addReactionButton, reactionsRow } from '../conversation/comment.js';
import { detailsLoading } from '../dom.js';
import { openPicker } from '../menus.js';
import { hostName, received, ui } from '../state.js';
import { changePullRequest } from '../status.js';
import { post } from '../transport.js';
import { Built, Icon, Labeled, Placeholders, StateIcon, When } from './parts.js';
import { closeBodyForm, editBody } from './pullRequest.js';
import { Reviewers } from './reviewers.js';

/** "octo opened this 3d ago · Updated 2h ago", leaving out what the code host did not send. */
function OpenedLine({ state }: { readonly state: OverviewState }): ReactNode {
  const parts: ReactNode[] = [];
  if (state.createdAt) parts.push(<Fragment key="opened">{state.author + ' opened this '}<When iso={state.createdAt} /></Fragment>);
  if (state.updatedAt) parts.push(<Fragment key="updated">{'Updated '}<When iso={state.updatedAt} /></Fragment>);
  return <>{parts.flatMap((part, index) => index === 0 ? [part] : [' · ', part])}</>;
}

export function Description({ state }: { readonly state: OverviewState }): ReactNode {
  const { details } = state;
  const description = state.conversation?.description;
  const canReact = description?.canReact === true;
  return <>
    <div className="section-head">
      <h3>Description</h3>
      <span className="hover-tools">
        <Built as="span" id="description-react" version={canReact ? description.id : ''} make={() => description?.canReact ? [addReactionButton(description.id, () => received.current?.conversation?.description?.reactions ?? [])] : []} />
        <button id="edit-body" className="icon-button" data-pr-action="" disabled={ui.busy} data-tip="Edit description" aria-label="Edit description" hidden={details?.canEdit !== true || ui.editingBody} onClick={editBody}><Icon svg={icons.edit} /></button>
      </span>
    </div>
    <p id="opened" className="muted opened"><OpenedLine state={state} /></p>
    <Body state={state} />
    <Built as="div" id="description-reactions" version={JSON.stringify(description ? [description.id, description.reactions, description.canReact] : null)}
      make={() => description ? [reactionsRow(description.id, description.reactions, description.canReact)] : []} />
  </>;
}

function Body({ state }: { readonly state: OverviewState }): ReactNode {
  const { details } = state;
  if (details !== undefined && ui.editingBody) return <BodyForm key="form" body={details.body} />;
  if (details === undefined) return <div key="text" id="body">{state.detailsError ? <span className="muted">{`Could not load from ${hostName()}: ` + state.detailsError}</span> : <Placeholders widths={[70, 55]} />}</div>;
  if (details.bodyHtml.trim()) return <div key="html" id="body" dangerouslySetInnerHTML={{ __html: details.bodyHtml }} />;
  return <div key="text" id="body"><span className="muted">No description.</span></div>;
}

/** The description as a text field with Cancel and Save. */
function BodyForm({ body }: { readonly body: string }): ReactNode {
  const area = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => { area.current?.focus(); }, []);
  return <div id="body">
    <textarea ref={area} aria-label="Description" defaultValue={body} />
    <div className="row actions review-actions">
      <button className="quiet" onClick={closeBodyForm}><Labeled label="Cancel" /></button>
      <button className="primary" data-pr-action="" disabled={ui.busy} onClick={() => { changePullRequest({ action: 'edit-body', body: area.current?.value ?? '' }); }}><Labeled label="Save" /></button>
    </div>
  </div>;
}

function PickButton({ what, tip, canEdit }: { readonly what: PickTarget; readonly tip: string; readonly canEdit: boolean }): ReactNode {
  return <button id={'pick-' + what} className="icon-button" data-pr-action="" disabled={ui.busy} data-tip={tip} aria-label={tip} hidden={!canEdit} onClick={() => { openPicker(what); }}><Icon svg={icons.gear} /></button>;
}

export function Rail({ state }: { readonly state: OverviewState }): ReactNode {
  const { details } = state;
  const loading = detailsLoading(state);
  const canEdit = details?.canEdit === true;
  const issues = state.conversation?.linkedIssues ?? [];
  return <>
    <section><div className="section-head"><h3>Reviewers</h3><PickButton what="reviewers" tip="Request reviewers" canEdit={canEdit} /></div><Reviewers state={state} /></section>
    <div id="details-box" className="details-box">
      <section>
        <div className="section-head"><h3>Assignees</h3><PickButton what="assignees" tip="Edit assignees" canEdit={canEdit} /></div>
        <ul id="assignees">
          {details?.assignees.length ? details.assignees.map((name) => <li key={name}>{name}</li>) : details ? <li className="muted">Nobody assigned.</li> : loading ? <li><Placeholders widths={[50]} /></li> : null}
        </ul>
      </section>
      <section>
        <div className="section-head"><h3>Labels</h3><PickButton what="labels" tip="Edit labels" canEdit={canEdit} /></div>
        <div id="labels" className="labels">
          {details?.labels.length ? details.labels.map((label) => <span key={label.name} className="label" style={{ '--label': '#' + label.color } as CSSProperties}>{label.name}</span>)
            : details ? <span className="muted">No labels.</span> : loading ? <Placeholders widths={[45]} /> : null}
        </div>
      </section>
      <section>
        <div className="section-head"><h3>Milestone</h3><PickButton what="milestone" tip="Set milestone" canEdit={canEdit} /></div>
        <div id="milestone">{details ? details.milestone ? <span>{details.milestone.title}</span> : <span className="muted">No milestone.</span> : loading ? <Placeholders widths={[40]} /> : null}</div>
      </section>
      <section id="development" hidden={issues.length === 0}>
        <h3>Development</h3>
        <ul id="linked-issues">
          {issues.map((issue) => <li key={issue.number} className="row" title={issue.open ? 'Open; merging this PR closes it' : 'Closed'}>
            <StateIcon shape={issue.open ? 'idle' : 'done'} tone={issue.open ? 'ok' : 'muted'} /><a href={issue.url}>{'#' + issue.number + ' ' + issue.title}</a>
          </li>)}
        </ul>
      </section>
    </div>
  </>;
}

/** The Linked changes card: each other repository's PR and its state, or the branch Claude made there, with their actions. */
export function LinkedChanges({ state }: { readonly state: OverviewState }): ReactNode {
  const rows = state.linked ?? [];
  if (state.localMode === true || !rows.some((row) => row.pullRequest !== undefined)) return null;
  const sourceLabels = { mention: 'Mentioned', pin: 'Pinned in the diff', claude: 'Claude worked here', manual: 'Linked by you' } as const;
  const send = (action: 'linked-open' | 'linked-push' | 'linked-draft' | 'unlink', key: string): void => { post({ action, key }); };
  return <>
    <div className="section-head"><h3>Linked changes</h3></div>
    <ul id="linked-rows">
      {rows.map((row) => {
        const pr = row.pullRequest;
        const facts: [string, string][] = [];
        if (pr) {
          facts.push([pr.state === 'merged' ? 'Merged' : pr.state === 'closed' ? 'Closed' : pr.draft ? 'Draft' : 'Open', pr.state === 'closed' ? 'bad' : '']);
          if (pr.checks) facts.push([pr.checks === 'success' ? 'Checks passed' : pr.checks === 'failure' ? 'Checks failed' : 'Checks running', pr.checks === 'success' ? 'ok' : pr.checks === 'failure' ? 'bad' : 'wait']);
          if (pr.review) facts.push([pr.review === 'approved' ? 'Approved' : pr.review === 'changes' ? 'Changes requested' : 'Review required', pr.review === 'approved' ? 'ok' : pr.review === 'changes' ? 'bad' : '']);
        }
        if (row.branch && (!pr || pr.headBranch !== row.branch)) facts.push(['Branch ' + row.branch, '']);
        if (row.unpushed) facts.push([row.unpushed === 1 ? '1 not pushed' : row.unpushed + ' not pushed', 'wait']);
        if (row.problem) facts.push([row.problem, 'bad']);
        return <li key={row.key} className="linked-row">
          <div className="what">
            <div className="name">
              <span className="repo">{row.repository}</span>
              {pr ? <a href={pr.url}>{'#' + pr.number + ' ' + pr.title}</a> : <span className="title muted">No PR</span>}
            </div>
            <div className="facts" title={row.sources.map((source) => sourceLabels[source]).join(', ')}>{facts.map(([text, tone]) => <span key={text} className={tone}>{text}</span>)}</div>
          </div>
          <div className="row">
            <button className="quiet" title="Hide this link until you link it again" onClick={() => { send('unlink', row.key); }}><Labeled label="Unlink" /></button>
            {pr && row.local ? <button onClick={() => { send('linked-open', row.key); }}><Labeled label="Open review" /></button> : null}
            {row.unpushed && pr ? <button className="primary" disabled={!pr.canPush || state.claude.running}
              title={!pr.canPush ? 'You cannot push to this PR.' : state.claude.running ? 'Agent is working. Push when it is done.' : 'Push the agent\'s commits to ' + pr.headBranch} onClick={() => { send('linked-push', row.key); }}>
              <Labeled label={'Push ' + row.unpushed + (row.unpushed === 1 ? ' commit' : ' commits')} /></button>
              : row.unpushed ? <button className="primary" disabled={state.claude.running} title={'Push ' + (row.branch ?? 'the branch') + ' and open a draft PR that mentions this one'} onClick={() => { send('linked-draft', row.key); }}>
                <Labeled label="Push and open draft PR" /></button> : null}
          </div>
        </li>;
      })}
    </ul>
  </>;
}
