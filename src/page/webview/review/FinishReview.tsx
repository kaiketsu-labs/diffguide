/** Finish review: the button, and the dropdown under it with a summary, the verdict and a submit button that names it. */
import type { ReviewEvent } from '../../../core/forge.js';
import { type ReactNode, useEffect, useRef } from 'react';
import { icons } from '../../icons.js';
import type { OverviewState } from '../../protocol.js';
import { attachMentions } from '../conversation/mentions.js';
import { detailsLoading } from '../dom.js';
import { Icon, Labeled } from '../header/parts.js';
import { changePullRequest } from '../status.js';
import { ui } from '../state.js';
import { mergeReady } from '../header/merge.js';
import { askDiscard, closeReviewForm, discardAsked, pendingCount, pickedVerdict, pickVerdict, submitReview, toggleReviewForm } from './finish.js';

const confirmLabels: Record<ReviewEvent, string> = { comment: 'Submit comment', requestChanges: 'Request changes', approve: 'Submit approval' };
const verdicts: readonly (readonly [ReviewEvent, string])[] = [['comment', 'Comment'], ['requestChanges', 'Request changes'], ['approve', 'Approve']];

export function FinishReview({ state }: { readonly state: OverviewState }): ReactNode {
  const count = pendingCount();
  const picked = pickedVerdict();
  const loading = detailsLoading(state);
  const box = useRef<HTMLDivElement>(null);
  const summary = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (summary.current && box.current) attachMentions(summary.current, box.current);
  }, []);
  return <span id="bar-review" className="menu-anchor pr-only" hidden={state.details?.open !== true}>
    <button id="finish-review" className={'small' + (mergeReady(state) ? '' : ' primary')} aria-haspopup="true" aria-expanded="false" onClick={toggleReviewForm}>
      <span id="finish-label"><Icon svg={icons.check} />Finish review</span><span id="finish-count" className="finish-count" hidden={!count}>{count ?? ''}</span><Icon svg={icons.caret} />
    </button>
    <div id="review-box" ref={box} className="picker toolbar-menu review-menu" hidden>
      <div className="review-head"><b>Your review</b><span id="pending-note" className="muted" hidden={!count}>{count + ' pending, only you see them'}</span></div>
      <ul id="pending-list" className="pending-list" hidden onClick={closeReviewForm} />
      <textarea id="review" ref={summary} placeholder={picked === 'approve' ? 'Leave a summary (optional for approval)' : 'Leave a summary'} aria-label="Review summary" disabled={loading} />
      <p id="author-note" className="muted" hidden={!ui.author}>This is your PR, so you can only comment.</p>
      <span id="verdicts" className="seg" role="group" aria-label="Verdict" hidden={ui.author}>
        {verdicts.map(([verdict, label]) => <button key={verdict} data-verdict={verdict} aria-pressed={verdict === picked} onClick={() => { pickVerdict(verdict); }}>{label}</button>)}
      </span>
      <div id="review-foot" className="row review-foot">
        {discardAsked() ? <>
          <span className="muted gap">{count ? 'Discard ' + count + ' pending comment' + (count === 1 ? '' : 's') + '? Nobody saw them yet.' : 'Discard your pending review? Nobody saw it yet.'}</span>
          <button className="quiet small" onClick={() => { askDiscard(false); }}><Labeled label="Cancel" /></button>
          <button className="primary small" data-pr-action="" disabled={ui.busy} onClick={() => { askDiscard(false); changePullRequest({ action: 'discard-review' }); }}><Labeled label="Discard" /></button>
        </> : <>
          {count === undefined ? null : <button className="quiet small" data-pr-action="" disabled={ui.busy} onClick={() => { askDiscard(true); }}><Labeled label="Discard pending" /></button>}
          <span className="gap" />
          <button className="quiet small" onClick={closeReviewForm}><Labeled label="Cancel" /></button>
          <button id="submit-review" className="primary small" disabled={ui.busy || loading} onClick={submitReview}><Icon svg={picked === 'requestChanges' ? icons.requestChanges : icons.check} />{confirmLabels[picked]}</button>
        </>}
      </div>
    </div>
  </span>;
}
