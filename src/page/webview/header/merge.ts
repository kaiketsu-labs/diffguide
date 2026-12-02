/** Merge form, merge checklist and branch update menus. */
import type { ChangeRequestConversation, ChangeRequestDetails, MergeMethod } from '../../../core/forge.js';
import type { OverviewState } from '../../protocol.js';
import { isWriter } from '../conversation/comment.js';
import { icons } from '../../icons.js';
import { $, el, icon, setLabel, stateIcon, type StateShape } from '../dom.js';
import { keptPanel, openMenu } from '../Menu.js';
import { commitsOf } from '../range.js';
import { hostName, received, ui } from '../state.js';
import { changePullRequest } from '../status.js';

/** The open merge form; its button confirms on the next click, after `openedAt` plus a double-click's time. */
let mergeForm: { readonly auto: boolean; readonly openedAt: number } | undefined;
export const methodLabels: Record<MergeMethod, string> = { squash: 'Squash and merge', merge: 'Create a merge commit', rebase: 'Rebase and merge' };

/** Whether the viewer could merge right now: open, not a draft, a method allowed, no conflicts, not blocked and not queued. */
export function mergeable(state: OverviewState): boolean {
  const { details } = state;
  const merge = state.conversation?.merge;
  return details !== undefined && merge !== undefined && details.open && !details.draft && details.mergeMethods.length > 0 && details.mergeable !== 'no'
    && merge.queuePosition === undefined && !(merge.state === 'blocked' && !merge.canBypass && !merge.mergeQueue);
}

/** The author's PR is ready: it can merge, its checks do not fail and nobody asked for changes. Merging is then their next step. */
export function mergeReady(state: OverviewState): boolean {
  const { details } = state;
  return details !== undefined && details.viewerIsAuthor && mergeable(state) && state.conversation?.merge.state === 'clean'
    && !details.checks.some((check) => check.state === 'failure') && !details.reviewers.some((reviewer) => reviewer.state === 'changes');
}

/** The header's Merge button, only for the author of a PR that is ready, and then the one filled button of the row; otherwise Finish review is filled and merging stays in the status menu. */
export function renderMergeHead(state: OverviewState): void {
  const ready = mergeReady(state);
  $('merge-head').hidden = !ready;
  $('merge-head').classList.toggle('primary', ready);
  $('finish-review').classList.toggle('primary', !ready);
}

/** Fade the checks list's bottom edge while more rows wait below it, so a row cut by the scroll edge reads as a scroll hint. */
export function fadeChecks(): void {
  const list = $('checks');
  list.classList.toggle('more', list.scrollTop + list.clientHeight < list.scrollHeight - 1);
}

/** The merge menu under the status button; it stays in the page so the page can fill it while closed. */
let showMergeMenu: ((open?: boolean) => void) | undefined;

/** Show or hide the merge menu; the header's Merge button opens it with the commit fields already out. */
export function toggleMergeMenu(startMerge = false): void {
  showMergeMenu ??= keptPanel({ trigger: 'status-button', node: $('merge-menu'), others: [$('merge-head')], focus: false, onClose: closeMergeForm });
  showMergeMenu();
  if ($('status-button').getAttribute('aria-expanded') !== 'true') return;
  fadeChecks();
  if (startMerge) openMergeForm(false);
}

export function closeMergeMenu(): void {
  showMergeMenu?.(false);
}

/** Default merge commit wording, as the repository's settings tell GitHub to fill it in. */
function mergeDefaults(method: MergeMethod): { readonly headline: string; readonly body: string } {
  const state = received.current;
  const details = state?.details;
  const defaults = state?.conversation?.commitDefaults;
  if (!state || !details || !defaults) return { headline: '', body: '' };
  const suffix = state.number === undefined ? '' : ' (#' + state.number + ')';
  const commits = commitsOf(state);
  if (method === 'squash') {
    const [only] = commits.length === 1 ? commits : [];
    const headline = (defaults.squashTitle === 'COMMIT_OR_PR_TITLE' && only ? only.headline : details.title) + suffix;
    const body = defaults.squashBody === 'PR_BODY' ? details.body : defaults.squashBody === 'BLANK' ? ''
      : commits.map((commit) => '* ' + commit.headline + (commit.message.trim() ? '\n\n' + commit.message.trim() : '')).join('\n\n');
    return { headline, body };
  }
  const owner = details.headRepository?.split('/')[0] ?? new URL(state.url).pathname.split('/')[1] ?? '';
  const headline = defaults.mergeTitle === 'PR_TITLE' ? details.title + suffix : 'Merge pull request #' + (state.number ?? '') + ' from ' + owner + ':' + state.headBranch;
  const body = defaults.mergeBody === 'PR_TITLE' ? details.title : defaults.mergeBody === 'PR_BODY' ? details.body : '';
  return { headline, body };
}

/** Open the commit fields above the merge row; the clicked button turns into its own confirm button. */
function openMergeForm(auto: boolean): void {
  mergeForm = { auto, openedAt: Date.now() };
  const { headline, body } = mergeDefaults(ui.mergeMethod);
  const title = $<HTMLInputElement>('merge-headline');
  $<HTMLTextAreaElement>('merge-body').value = body;
  title.value = headline;
  $('merge-form').hidden = ui.mergeMethod === 'rebase';
  $<HTMLInputElement>('merge-delete').checked = false;
  drawMergeButtons();
  (ui.mergeMethod === 'rebase' ? $(auto ? 'auto-merge' : 'merge') : title).focus();
}

export function closeMergeForm(): void {
  mergeForm = undefined;
  $('merge-form').hidden = true;
  drawMergeButtons();
}

/** The merge row's buttons, as the open form and GitHub's merge state allow. */
export function drawMergeButtons(): void {
  const merge = received.current?.conversation?.merge;
  const form = mergeForm;
  const mergeButton = $('merge');
  setLabel(mergeButton, form?.auto === false ? 'Confirm merge' : merge?.mergeQueue ? 'Merge when ready' : 'Merge');
  mergeButton.classList.toggle('primary', form?.auto === false);
  mergeButton.hidden = form?.auto === true;
  const auto = $('auto-merge');
  setLabel(auto, form?.auto ? 'Confirm auto-merge' : 'Enable auto-merge');
  auto.className = form?.auto ? '' : 'quiet';
  auto.hidden = form ? !form.auto : !merge?.canEnableAutoMerge || merge.autoMerge !== undefined || merge.state === 'clean' || merge.mergeQueue;
  $('merge-cancel').hidden = !form;
  $('merge-delete-label').hidden = form?.auto !== false || received.current?.details?.branchDeletable !== true;
  $('method-text').textContent = methodLabels[ui.mergeMethod];
}

/** Open the merge form on the first click and merge on the second; a double-click's second click does nothing. */
export function clickMerge(auto: boolean): void {
  if (mergeForm?.auto !== auto) { openMergeForm(auto); return; }
  if (Date.now() - mergeForm.openedAt < 400) return;
  const message = ui.mergeMethod === 'rebase' ? {} : { headline: $<HTMLInputElement>('merge-headline').value, body: $<HTMLTextAreaElement>('merge-body').value };
  if (auto) changePullRequest({ action: 'auto-merge', method: ui.mergeMethod, ...message });
  else changePullRequest({ action: 'merge', method: ui.mergeMethod, ...message, deleteBranch: $<HTMLInputElement>('merge-delete').checked && received.current?.details?.branchDeletable === true });
}

export function openMethodMenu(): void {
  openMenu({ trigger: 'method', align: 'start', className: 'method-menu', entries: () => (received.current?.details?.mergeMethods ?? []).map((method) => ({
    kind: 'radio', label: [methodLabels[method]], checked: method === ui.mergeMethod, pick: () => {
      ui.mergeMethod = method;
      if (mergeForm) openMergeForm(mergeForm.auto);
      else drawMergeButtons();
    },
  })) });
}

/** The ways the code host can update the branch; the button runs the only one directly. */
const updateMethods = (): readonly ('merge' | 'rebase')[] => received.current?.features.updateBranchMethods ?? [];

/** Labels the Update branch button for the only method the code host offers, else for the menu. */
export function drawUpdateButton(): void {
  const [only, ...more] = updateMethods();
  $('update-branch').replaceChildren(icon(icons.sync), only !== undefined && more.length === 0 ? 'Update with ' + only : 'Update branch');
  $('update-branch').setAttribute('aria-haspopup', String(more.length > 0));
}

export function openUpdateMenu(): void {
  const update = (method: 'merge' | 'rebase'): void => { changePullRequest({ action: 'update-branch', method }); };
  const [only, ...more] = updateMethods();
  if (only !== undefined && more.length === 0) { update(only); return; }
  openMenu({ trigger: 'update-branch', className: 'update-menu', entries: () => [
    ...updateMethods().includes('merge') ? [{ kind: 'action', label: ['Update with merge commit'], run: () => update('merge') } as const] : [],
    ...updateMethods().includes('rebase') ? [{ kind: 'action', label: [el('span', '', 'Update with rebase'), el('span', 'muted', 'Rewrites commits')], run: () => update('rebase') } as const] : [],
  ] });
}

/** GitHub's merge box checklist beyond reviews and checks, which have their own sections: conflicts, branch rules and auto-merge. */
export function mergeChecklist(details: ChangeRequestDetails, conversation: ChangeRequestConversation): HTMLLIElement[] {
  const rows: HTMLLIElement[] = [];
  const add = (tone: string, shape: StateShape, text: string): void => {
    const row = el('li');
    row.append(stateIcon(shape, tone), el('span', '', text));
    rows.push(row);
  };
  const { merge } = conversation;
  if (details.mergeable === 'no') add('bad', 'failed', 'Conflicts with the base branch');
  else if (details.mergeable === 'unknown') add('wait', 'active', 'Checking for conflicts');
  if (merge.state === 'blocked') add('bad', 'failed', 'Merging is blocked' + (merge.canBypass ? '. You may merge anyway, bypassing the rules.' : '.'));
  if (merge.state !== 'clean' && !merge.autoMergeAllowed && merge.autoMerge === undefined && !merge.mergeQueue && isWriter(conversation)) add('muted', 'idle', 'Auto-merge is off in this repository\'s settings.');
  return rows;
}

/** The merge card's first line: whether the PR can merge, and why not in one sentence. */
export function mergeSummary(details: ChangeRequestDetails, conversation: ChangeRequestConversation): { readonly tone: 'ok' | 'bad' | 'wait'; readonly title: string; readonly reason: string } {
  const { merge } = conversation;
  const count = (state: string): number => details.checks.filter((check) => check.state === state).length;
  const plural = (n: number, word: string): string => n + ' ' + word + (n === 1 ? '' : 's');
  const blocking = [
    ...details.mergeable === 'no' ? ['it conflicts with the base branch'] : [],
    ...merge.reviewDecision === 'changes' ? ['changes were requested'] : [],
    ...count('failure') ? [plural(count('failure'), 'check') + (count('failure') === 1 ? ' is' : ' are') + ' failing'] : [],
    ...merge.reviewDecision === 'required' ? ['a review is required'] : [],
  ];
  const waiting = [
    ...count('pending') ? [plural(count('pending'), 'check') + ' still running'] : [],
    ...details.mergeable === 'unknown' ? [`${hostName()} is checking for conflicts`] : [],
  ];
  const sentence = (parts: readonly string[]): string => {
    const text = parts.length > 1 ? parts.slice(0, -1).join(', ') + ' and ' + parts.at(-1) : parts[0] ?? '';
    return text.charAt(0).toUpperCase() + text.slice(1) + '.';
  };
  if (blocking.length) return { tone: 'bad', title: 'Can\'t merge yet', reason: sentence([...blocking, ...waiting]) };
  if (merge.state === 'blocked' && !merge.canBypass) return { tone: 'bad', title: 'Can\'t merge yet', reason: 'Branch rules block merging.' };
  if (waiting.length) return { tone: 'wait', title: 'Waiting', reason: sentence(waiting) };
  return { tone: 'ok', title: 'Ready to merge', reason: count('success') ? 'All checks passed.' : 'Nothing blocks merging.' };
}
