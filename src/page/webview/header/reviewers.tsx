/** Reviewers, review dismissal and the base branch menu. */
import { Fragment, type ReactNode, useRef } from 'react';
import { icons } from '../../icons.js';
import type { OverviewState } from '../../protocol.js';
import { isWriter } from '../conversation/comment.js';
import { detailsLoading } from '../dom.js';
import { isMenuOpen, openSearchMenu, redrawMenus } from '../Menu.js';
import { askInMenu } from '../menus.js';
import { ui } from '../state.js';
import { changePullRequest } from '../status.js';
import { post } from '../transport.js';
import { Icon, Labeled, Placeholders, sendOrCancel, StatusRow, ToolButton } from './parts.js';
import { notifyHeader } from './store.js';

/** The branch chip with its change pencil beside it, as one item of the byline. */
export function BaseRef({ children }: { readonly children: ReactNode }): ReactNode {
  return <span className="menu-anchor base-ref">
    {children}
    <button id="change-base" className="icon-button" data-pr-action="" disabled={ui.busy} aria-haspopup="true" title="Change base branch" aria-label="Change base branch" onClick={openBaseMenu}><Icon svg={icons.edit} /></button>
  </span>;
}

/** The reviewers and their tools, with the dismiss form under the reviewer it is open for. */
export function Reviewers({ state }: { readonly state: OverviewState }): ReactNode {
  const { details, conversation } = state;
  return <ul id="reviewers">
    {details === undefined ? detailsLoading(state) ? <li><Placeholders widths={[55]} /></li> : null : <>
      {details.reviewers.map((reviewer) => {
        const tools: ReactNode[] = [];
        if (details.canEdit && details.open && reviewer.team === undefined && reviewer.state !== 'requested' && reviewer.rerequested !== true && reviewer.name !== conversation?.viewerLogin) {
          tools.push(<ToolButton key="again" svg={icons.sync} tip="Re-request review" busy={ui.busy} onClick={() => { changePullRequest({ action: 'rerequest', login: reviewer.name }); }} />);
        }
        if (isWriter(conversation) && details.open && (reviewer.state === 'approved' || reviewer.state === 'changes') && conversation?.reviewIds[reviewer.name] !== undefined) {
          tools.push(<ToolButton key="dismiss" svg={icons.close} tip="Dismiss review" busy={ui.busy} onClick={() => {
            ui.dismissing = { login: reviewer.name, text: '' };
            notifyHeader();
            document.querySelector<HTMLElement>('#reviewers textarea')?.focus();
          }} />);
        }
        return <Fragment key={reviewer.team === undefined ? reviewer.name : 'team:' + reviewer.team}>
          <StatusRow state={reviewer.state} name={reviewer.name} tools={tools} note={reviewer.rerequested === true ? ' · Re-requested' : ''} />
          {ui.dismissing?.login === reviewer.name ? <DismissForm form={ui.dismissing} /> : null}
        </Fragment>;
      })}
      {details.reviewers.length ? null : <li className="muted">No reviewers yet.</li>}
    </>}
  </ul>;
}

function DismissForm({ form }: { readonly form: { readonly login: string; text: string } }): ReactNode {
  const area = useRef<HTMLTextAreaElement>(null);
  const placeholder = 'Why dismiss it? Everyone on the PR sees this.';
  const submit = (): void => {
    if (!form.text.trim()) { area.current?.focus(); return; }
    changePullRequest({ action: 'dismiss-review', login: form.login, text: form.text });
  };
  return <li className="dismiss-form">
    <textarea ref={area} data-draft="dismiss" placeholder={placeholder} aria-label={placeholder} defaultValue={form.text} onChange={(event) => { form.text = event.target.value; }} onKeyDown={sendOrCancel(submit, closeDismissForm)} />
    <div className="row ask-row">
      <span className="gap" />
      <button className="quiet" onClick={closeDismissForm}><Labeled label="Cancel" /></button>
      <button className="primary" data-pr-action="" disabled={ui.busy} onClick={submit}><Labeled label="Dismiss review" /></button>
    </div>
  </li>;
}

export function closeDismissForm(): void {
  ui.dismissing = undefined;
  notifyHeader();
}

/** The base branch menu: a filter over the branches the PR could merge into; GitHub's list arrives after it opens. Picking one asks first. */
function openBaseMenu(): void {
  if (ui.busy) return;
  if (!isMenuOpen('change-base')) ui.baseBranches = undefined;
  openSearchMenu({
    trigger: 'change-base', align: 'start', className: 'toolbar-menu base-menu', placeholder: 'Filter branches',
    items: (query) => {
      const typed = query.trim().toLowerCase();
      const names = typeof ui.baseBranches === 'string' || ui.baseBranches === undefined ? [] : ui.baseBranches.filter((name) => name.toLowerCase().includes(typed));
      return names.slice(0, 200).map((name) => ({ key: name, label: [name] }));
    },
    note: (query, shown) => typeof ui.baseBranches === 'string' ? 'Could not load branches: ' + ui.baseBranches : ui.baseBranches === undefined ? 'Loading…' : shown ? '' : query.trim() ? 'No matches.' : 'No other branches.',
    pick: (name) => { askInMenu('change-base', 'Change the base branch to ' + name + '? The diff and checks follow.', 'Change base', () => changePullRequest({ action: 'change-base', branch: name }), true, 'start'); },
  });
  if (isMenuOpen('change-base')) post({ action: 'branches' });
}

export function renderBaseMenu(): void {
  redrawMenus();
}
