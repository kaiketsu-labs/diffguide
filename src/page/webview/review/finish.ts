/** The Finish review form's state: the verdict, a discard being asked, and the form under Finish review opening and closing. */
import type { ReviewEvent } from '../../../core/forge.js';
import { $ } from '../dom.js';
import { notifyHeader } from '../header/store.js';
import { keptPanel } from '../Menu.js';
import { received, ui } from '../state.js';
import { setBusy } from '../status.js';
import { post } from '../transport.js';

/** Picked in the form; every open starts at Comment so a stray submit can't approve. */
let verdict: ReviewEvent = 'comment';
let discarding = false;

/** The form under Finish review; it stays in the page so the page can fill it while closed. */
let showForm: ((open?: boolean) => void) | undefined;

/** The verdict the form shows: the author of a PR can only comment. */
export const pickedVerdict = (): ReviewEvent => ui.author ? 'comment' : verdict;
export const discardAsked = (): boolean => discarding;

/** Comments in your pending review, or undefined without one. */
export function pendingCount(): number | undefined {
  // The details' count comes from a separate read that can lag the threads the pending list shows, so count what the list shows.
  return received.current?.details?.pendingComments === undefined ? undefined
    : (received.current.github ?? []).reduce((sum, thread) => sum + thread.messages.filter((message) => message.pending).length, 0);
}

export function toggleReviewForm(): void {
  if ($('finish-review').getAttribute('aria-expanded') === 'true') closeReviewForm();
  else openReviewForm();
}

export function submitReview(): void {
  $('error').textContent = '';
  setBusy(true);
  post({ action: 'review', event: pickedVerdict(), body: $<HTMLTextAreaElement>('review').value });
}

function openReviewForm(): void {
  verdict = 'comment';
  discarding = false;
  notifyHeader();
  showForm ??= keptPanel({ trigger: 'finish-review', node: $('review-box'), focus: $('review'), onClose: formClosed });
  showForm(true);
}

/** Close the form; the typed summary stays for next time. */
export function closeReviewForm(): void {
  showForm?.(false);
}

function formClosed(): void {
  discarding = false;
  notifyHeader();
}

export function pickVerdict(next: ReviewEvent): void {
  verdict = next;
  notifyHeader();
}

/** Ask, or stop asking, to discard the pending review. */
export function askDiscard(on: boolean): void {
  discarding = on;
  notifyHeader();
}
