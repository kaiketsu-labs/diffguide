/** The PR's title and description being edited, the copy chips, and the one status the merge button tells. */
import type { ChangeRequestDetails } from '../../../core/forge.js';
import { icons } from '../../icons.js';
import type { OverviewState } from '../../protocol.js';
import { $, el, icon } from '../dom.js';
import { ui } from '../state.js';
import { notifyHeader } from './store.js';

/** Copy `value` to the clipboard; `copied` runs when it worked, else the page's error line says what failed. */
export function copyValue(value: string, what: string, copied: () => void): void {
  void navigator.clipboard.writeText(value).then(copied, () => { $('error').textContent = 'Could not copy the ' + what + '.'; });
}

/** A chip showing `text` that copies `value`; `what` names the value in its tooltip and error. */
export function copyRef(text: string, value: string, what: string): HTMLButtonElement {
  const ref = el('button', 'ref');
  ref.title = 'Copy ' + what;
  const copy = icon(icons.copy);
  copy.classList.add('copy');
  const done = icon(icons.check);
  done.classList.add('done');
  ref.append(el('span', 'ref-text', text), copy, done);
  ref.addEventListener('click', () => {
    copyValue(value, what, () => {
      ref.classList.add('copied');
      setTimeout(() => ref.classList.remove('copied'), 1500);
    });
  });
  return ref;
}

let editingTitle = false;

export const titleEditing = (): boolean => editingTitle;

/** Swap the title for a text field with Cancel and Save. */
export function editTitle(): void {
  editingTitle = true;
  notifyHeader();
}

export function closeTitleForm(): void {
  editingTitle = false;
  notifyHeader();
}

/** Open the description for editing; redraws leave it alone until it closes. */
export function editBody(): void {
  ui.editingBody = true;
  notifyHeader();
}

export function closeBodyForm(): void {
  ui.editingBody = false;
  notifyHeader();
}

/** The merge status button: a colored dot and the one thing that matters most; `who` lists the rest on hover. */
export interface HeadStatus { readonly tone: 'ok' | 'bad' | 'wait' | 'muted' | 'merged'; readonly label: string; readonly who: string }

/** "Approved" or "Changes requested", naming who on hover; nothing while the review is only comments or still waiting. */
export function reviewVerdict(reviewers: ChangeRequestDetails['reviewers']): HeadStatus | undefined {
  for (const [state, tone, label] of [['changes', 'bad', 'Changes requested'], ['approved', 'ok', 'Approved']] as const) {
    const names = reviewers.filter((reviewer) => reviewer.state === state).map((reviewer) => reviewer.name);
    if (names.length) return { tone, label, who: label + ' by ' + names.join(', ') };
  }
  return undefined;
}

/** "Pre-commit failing" for one failing check, "2 checks failing" for more. */
export function failingCheck(details: ChangeRequestDetails): HeadStatus | undefined {
  const failing = details.checks.filter((check) => check.state === 'failure').map((check) => check.name);
  const [first] = failing;
  return first === undefined ? undefined : { tone: 'bad', label: failing.length === 1 ? first + ' failing' : failing.length + ' checks failing', who: failing.join(', ') + (failing.length === 1 ? ' is failing' : ' are failing') };
}

/** Where the PR stands, worst news first: ended, draft, failing checks, changes requested, conflicts, blocked, running checks, then the review. */
export function mergeStatus(state: OverviewState): HeadStatus | undefined {
  const { details, conversation } = state;
  if (!details) return undefined;
  if (details.merged) return { tone: 'merged', label: 'Merged', who: 'Merged' };
  if (!details.open) return { tone: 'bad', label: 'Closed', who: 'Closed without merging' };
  if (details.draft) return { tone: 'muted', label: 'Draft', who: 'Mark it ready for review before merging' };
  const merge = conversation?.merge;
  const failing = failingCheck(details);
  const verdict = reviewVerdict(details.reviewers);
  const running = details.checks.some((check) => check.state === 'pending');
  const facts = [failing?.who, verdict?.who, running ? 'Checks are running' : undefined, details.mergeable === 'no' ? 'Conflicts with the base branch' : undefined].filter((fact) => fact !== undefined).join('. ');
  const say = (tone: HeadStatus['tone'], label: string): HeadStatus => ({ tone, label, who: facts || label });
  if (failing) return say('bad', failing.label);
  if (verdict?.tone === 'bad') return say('bad', verdict.label);
  if (details.mergeable === 'no') return say('bad', 'Conflicts');
  if (merge?.state === 'blocked' && !merge.canBypass) return say(merge.reviewDecision === 'required' ? 'wait' : 'bad', merge.reviewDecision === 'required' ? 'Review required' : 'Merge blocked');
  if (running) return say('wait', 'Checks running');
  if (verdict) return say(verdict.tone, verdict.label);
  if (merge?.reviewDecision === 'required') return say('wait', 'Review required');
  return say('ok', merge?.state === 'clean' ? 'Ready to merge' : 'Open');
}
