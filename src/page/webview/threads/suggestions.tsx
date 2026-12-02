/** Suggested changes and the batch that commits them. */
import { type ReactNode, useState } from 'react';
import type { GitHubMessageView, PickedSuggestion } from '../../protocol.js';
import { Button } from '../bridge.js';
import { hiddenComment } from '../conversation/timeline.js';
import { $, setLabel } from '../dom.js';
import { renderFiles } from '../files/render.js';
import { hostName, received, ui } from '../state.js';
import { changePullRequest } from '../status.js';
import { post } from '../transport.js';
import type { Thread } from '../types.js';

/** GitHub suggestions picked to commit together, by comment id. */
export const batch = new Map<string, PickedSuggestion>();

/** Commit and Add to batch for a GitHub suggestion the viewer can push. */
export function SuggestionRow({ thread, entry }: { readonly thread: Extract<Thread, { source: 'github' }>; readonly entry: GitHubMessageView }): ReactNode {
  const details = received.current?.details;
  if (!entry.suggestion || thread.outdated || thread.side !== 'new' || !details?.canEdit || !details.open || hiddenComment(entry)) return null;
  const picked = batch.has(entry.id);
  return <div className="row suggest-row">
    <span className="gap" />
    <Button label={picked ? 'Remove from batch' : 'Add to batch'} onClick={() => {
      if (picked) batch.delete(entry.id);
      else batch.set(entry.id, { thread: thread.id, comment: entry.id });
      renderBatch();
      renderFiles([thread.path]);
    }} />
    <Button label="Commit suggestion" className="primary" data-pr-action="" disabled={ui.busy} title="Commits the change to the PR branch and pushes it."
      onClick={() => changePullRequest({ action: 'commit-suggestions', picked: [{ thread: thread.id, comment: entry.id }] })} />
  </div>;
}

export function renderBatch(): void {
  const node = $<HTMLButtonElement>('commit-batch');
  node.hidden = batch.size === 0;
  setLabel(node, 'Commit ' + batch.size + (batch.size === 1 ? ' suggestion' : ' suggestions'));
}

/** Option picked on each message's suggestions, by thread id and message index. */
const pickedOptions = new Map<string, number>();

/** A message's suggestions as a small diff against the commented lines; several suggestions are options to switch between. */
export function SuggestionCard({ thread, index, suggestions }: { readonly thread: Extract<Thread, { source: 'local' }>; readonly index: number; readonly suggestions: readonly (readonly string[])[] }): ReactNode {
  const key = thread.id + ':' + index;
  const [chosen, choose] = useState(pickedOptions.get(key));
  const picked = Math.min(chosen ?? (thread.applied?.message === index ? thread.applied.option : 0), suggestions.length - 1);
  const where = { id: thread.id, message: index, option: picked };
  const canPush = received.current?.details?.canEdit === true;
  const done = thread.applied?.message === index ? thread.applied : undefined;
  const publish = <Button label="Publish suggestion" hidden={received.current?.localMode === true} title={`Adds it to your pending review as a ${hostName()} suggestion the author can commit.`}
    onClick={() => post({ action: 'publish-suggestion', ...where })} />;
  const line = (kind: 'add' | 'del', html: string, at: number): ReactNode =>
    <div key={kind + at} className={kind} dangerouslySetInnerHTML={{ __html: '<span class="sign">' + (kind === 'add' ? '+' : '-') + '</span>' + html }} />;
  return <div className="suggestion">
    <div className="row suggestion-head">
      <span className="muted">{suggestions.length > 1 ? suggestions.length + ' suggested options' : 'Suggested change'}</span>
      {suggestions.length > 1 ? <span className="seg">{suggestions.map((_, option) =>
        <Button key={option} label={'Option ' + (option + 1)} aria-pressed={option === picked} onClick={() => { pickedOptions.set(key, option); choose(option); }} />)}</span> : null}
    </div>
    <pre className="suggestion-diff">
      {(thread.original ?? []).map((html, at) => line('del', html, at))}
      {(suggestions[picked] ?? []).map((html, at) => line('add', html, at))}
    </pre>
    <div className="row actions">
      {done === undefined ? <>
        <span className="gap" />
        {publish}
        <Button label={canPush ? 'Commit suggestion' : 'Apply'} className="primary" onClick={() => post({ action: 'apply-suggestion', ...where })}
          title={received.current?.localMode ? 'Changes the file. Nothing is committed.' : !canPush ? 'Changes the file in the PR worktree. Nothing is committed, since you cannot push to this PR.'
            : received.current?.unpushed?.length ? 'Commits the change after the unpushed commits. Push them together.' : 'Commits the change to the PR branch and pushes it.'} />
      </> : done.done === 'pushed' ? <span className="muted gap">{'Option ' + (done.option + 1) + ' committed and pushed.'}</span>
        : done.done === 'committed' ? <span className="muted gap">{'Option ' + (done.option + 1) + ' committed, not pushed yet.'}</span>
        : <>
          <span className="muted gap">{'Option ' + (done.option + 1) + (received.current?.localMode ? ' applied, not committed.' : ' applied to the worktree, not committed.')}</span>
          <Button label="Discard" onClick={() => post({ action: 'discard-suggestion', id: thread.id })} />
          {publish}
        </>}
    </div>
  </div>;
}
