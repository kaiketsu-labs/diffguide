/** Header menus for the PR and its unpushed commits. */
import { type ReactNode, useLayoutEffect } from 'react';
import { icons } from '../../icons.js';
import type { OverviewState } from '../../protocol.js';
import { removeWorktreeQuestion } from '../../removeWorktree.js';
import { button, el } from '../dom.js';
import { closeMenu, type MenuEntry, openMenu, openPanel } from '../Menu.js';
import { askInMenu } from '../menus.js';
import { showCommits, showUnpushed } from '../range.js';
import { hostIcon, hostName, received, ui } from '../state.js';
import { changePullRequest, refreshPage } from '../status.js';
import { post } from '../transport.js';
import { Icon } from './parts.js';
import { notifyHeader } from './store.js';

function action(id: string, label: string, svg: string, run: () => void): MenuEntry {
  return { kind: 'action', id, label: [label], svg, run };
}

/** PR actions with labels, then Refresh; the connected conversation stays in Claude's menu. Local pages only have Refresh. */
export function openPageMenu(): void {
  openMenu({ trigger: 'page-menu-button', id: 'page-menu', entries: pageEntries });
}

function pageEntries(): MenuEntry[] {
  const state = received.current;
  if (!state) return [];
  const entries: MenuEntry[] = [];
  if (state.localMode !== true) {
    entries.push(action('pr', `Open on ${hostName()}`, hostIcon(), () => post({ action: 'pr' })));
    if (state.claude.link === undefined) entries.push(
      action('remove-worktree', 'Remove worktree', icons.trash, () => askInMenu('page-menu-button', removeWorktreeQuestion(state.number, state.unpushed?.length ?? 0), 'Remove worktree', () => post({ action: 'remove-worktree' }), true)),
      action('terminal', 'Open in terminal', icons.terminal, () => post({ action: 'terminal' })),
    );
    entries.push(action('link-pr', 'Link a PR…', icons.link, openLinkForm), { kind: 'divider' });
    const { details } = state;
    if (details?.canEdit === true && details.open) {
      const number = state.number === undefined ? 'this PR' : '#' + state.number;
      if (!details.draft) entries.push(action('draft', 'Convert to draft', icons.draftPullRequest, () => changePullRequest({ action: 'draft', draft: true })));
      entries.push(action('close-pr', 'Close pull request', icons.closePullRequest, () => askInMenu('page-menu-button', 'Close ' + number + ' without merging? You can reopen it later.', 'Close pull request', () => changePullRequest({ action: 'close' }), true)), { kind: 'divider' });
    }
  }
  entries.push(action('refresh', 'Refresh', icons.refresh, refreshPage));
  return entries;
}

function openLinkForm(): void {
  const close = (): void => { closeMenu('page-menu-button'); };
  const form = el('div', 'link-form');
  const input = el('input');
  input.type = 'text';
  input.placeholder = 'owner/repo#12 or link';
  input.setAttribute('aria-label', 'PR to link');
  const submit = (): void => { if (input.value.trim()) post({ action: 'link', link: input.value.trim() }); };
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') { event.preventDefault(); submit(); }
  });
  form.append(input, button('Cancel', close, 'quiet'), button('Link', submit, 'primary'));
  const node = el('div', 'picker toolbar-menu');
  node.id = 'page-menu';
  const list = el('div', 'picker-list');
  list.append(el('b', '', 'Link a PR'), form);
  node.append(list);
  openPanel({ trigger: 'page-menu-button', node, focus: input }, true);
}

/** The commits GitHub does not have yet, each opening its own changes, and all of them together. */
export function openUnpushedMenu(): void {
  openMenu({ trigger: 'push-menu', id: 'unpushed-menu', entries: () => [
    action('show-unpushed', 'Show changes', icons.show, showUnpushed),
    { kind: 'divider' },
    ...(received.current?.unpushed ?? []).map((commit): MenuEntry => ({ kind: 'action', label: [commit.subject, el('span', 'muted', commit.oid.slice(0, 7))], svg: icons.commit, title: commit.subject, run: () => showCommits(commit.oid, commit.oid) })),
  ] });
}

/** The state a push finished on; the button stays hidden until the next state recounts the commits. */
let pushedOn: OverviewState | undefined;

/** Push, with its menu of the unpushed commits, beside Claude's chip while the branch has any; only editors can push, so others get the menu alone. */
export function PushSplit({ state }: { readonly state: OverviewState }): ReactNode {
  const unpushed = state.unpushed?.length ?? 0;
  const pushOnly = ui.pushing || state.details?.canEdit === true;
  useLayoutEffect(fitPush);
  return <span id="push-split" className="menu-anchor split pr-only" hidden={(!ui.pushing && unpushed === 0) || pushedOn === state}>
    <button id="push" className={ui.pushing ? 'small busy' : 'small'} hidden={!pushOnly} disabled={ui.pushing} aria-label={ui.pushing ? 'Pushing' : `Push ${unpushed} unpushed commits`} onClick={pushCommits}>
      <Icon svg={ui.pushing ? icons.sync : icons.push} /><span className="push-label">{ui.pushing ? 'Pushing…' : 'Push'}</span>{ui.pushing ? '' : ' ' + unpushed}
    </button>
    <button id="push-menu" className="small split-menu" aria-label="Unpushed commits" aria-haspopup="true" aria-expanded="false" disabled={ui.pushing} onClick={openUnpushedMenu}>
      {pushOnly ? null : unpushed + ' unpushed'}<Icon svg={icons.chevronDown} />
    </button>
  </span>;
}

/** Drop Push's label when the toolbar runs out of room, before Claude's chip shrinks under Finish review. */
export function fitPush(): void {
  const push = document.getElementById('push');
  const split = document.getElementById('push-split');
  const toolbar = split?.parentElement;
  if (!push || !split || !toolbar) return;
  push.classList.remove('icon-only');
  // The toolbar is end-aligned, so it overflows to the left, which scrollWidth does not count.
  if (!split.hidden && split.getBoundingClientRect().left < toolbar.getBoundingClientRect().left) push.classList.add('icon-only');
}

export function pushCommits(): void {
  ui.pushing = true;
  notifyHeader();
  post({ action: 'push' });
}

/** The push finished or failed; on success the button stays hidden until the next state recounts the commits. */
export function pushEnded(pushed: boolean): void {
  if (!ui.pushing) return;
  ui.pushing = false;
  pushedOn = pushed ? received.current : undefined;
  notifyHeader();
}
