/** Forms for new comments on lines and on whole files. */
import { type ReactNode, useState } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { fullyRead } from '../../../core/readLines.js';
import type { LineRange } from '../../../core/reviewedFiles.js';
import { AgentButton, Button, Mount } from '../bridge.js';
import { githubField } from '../conversation/mentions.js';
import { $, el } from '../dom.js';
import { markViewed, selectedReadIds, unmarkRead } from '../files/marks.js';
import { renderFiles } from '../files/render.js';
import { selectedText } from '../files/selection.js';
import { collapsed, hostName, prefs, received, save, ui } from '../state.js';
import { post } from '../transport.js';
import type { Composer, FileComposer, Intent } from '../types.js';
import { sending } from './threadBox.js';

export function textarea(key: string, value: string, placeholder: string, onInput: (value: string) => void, onSubmit: () => void, onCancel: () => void): HTMLTextAreaElement {
  const area = el('textarea');
  area.value = value;
  area.placeholder = placeholder;
  area.dataset.draft = key;
  area.setAttribute('aria-label', placeholder);
  area.addEventListener('input', () => onInput(area.value));
  area.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); onSubmit(); } else if (event.key === 'Escape') onCancel();
  });
  return area;
}

const draftClass = (github: boolean): string => 'thread draft' + (github ? ' github' : '');

/** Local or On GitHub, for who sees a new comment. */
function TargetToggle({ target, pick }: { readonly target: 'claude' | 'github' | undefined; readonly pick: (value: 'claude' | 'github') => void }): ReactNode {
  return <span className="seg" hidden={received.current?.localMode === true} role="group" aria-label="Who sees this comment">
    {([['claude', 'Local'], ['github', `On ${hostName()}`]] as const).map(([value, label]) =>
      <button key={value} aria-pressed={target === value || (!target && value === 'claude')} onClick={() => { pick(value); }}>{label}</button>)}
  </span>;
}

/** Add to review and Post now for a comment on GitHub, after Cancel and a note while a review is in progress. */
function GitHubSend({ form, cancel, send }: { readonly form: string; readonly cancel: () => void; readonly send: (pending: boolean) => void }): ReactNode {
  const busySending = sending.has(form);
  const reviewing = received.current?.details?.pendingComments !== undefined;
  return <div className="row actions composer-actions">
    {reviewing ? <span className="chip pending" title="New comments go into your pending review.">Review in progress</span> : null}
    <span className="gap" />
    <Button label="Cancel" className="quiet" onClick={cancel} />
    <Button label={busySending && !ui.sentPending ? 'Sending…' : 'Post now'} disabled={busySending || reviewing} onClick={() => { send(false); }}
      title={reviewing ? `You have a review in progress, so ${hostName()} adds new comments to it. Submit the review to publish them.` : `Posts on ${hostName()} right away.`} />
    <Button label={busySending && ui.sentPending ? 'Sending…' : 'Add to review'} className="primary" disabled={busySending} title="Goes into your pending review. Nobody sees it until you submit the review." onClick={() => { send(true); }} />
  </div>;
}

/** Implement and Ask for a comment to the agent, after Cancel; both wait for text. */
function AgentSend({ form, text, cancel, send }: { readonly form: string; readonly text: string; readonly cancel: () => void; readonly send: (intent: Intent) => void }): ReactNode {
  const busySending = sending.has(form);
  const empty = busySending || !text.trim();
  return <div className="row actions composer-actions">
    <span className="gap" />
    <Button label="Cancel" className="quiet" onClick={cancel} />
    <AgentButton intent="implement" label="Implement" title="Agent changes the code" disabled={empty} onClick={() => { send('implement'); }} />
    <AgentButton intent="ask" label={busySending ? 'Sending…' : 'Ask'} title="Agent answers without editing" disabled={empty} onClick={() => { send('ask'); }} />
  </div>;
}

/** A new comment on lines: Local, where the agent answers it or changes the code, or On GitHub. */
export function ComposerBox({ draft }: { readonly draft: Composer }): ReactNode {
  const github = draft.target === 'github' && !received.current?.localMode;
  return <div className={draftClass(github)}><ComposerParts draft={draft} /></div>;
}

/** `ComposerBox` for code that builds the page with DOM calls. */
export function composerBox(draft: Composer): HTMLElement {
  const box = el('div', draftClass(draft.target === 'github' && !received.current?.localMode));
  const root = createRoot(box);
  flushSync(() => { root.render(<ComposerParts draft={draft} />); });
  return box;
}

function ComposerParts({ draft }: { readonly draft: Composer }): ReactNode {
  const github = draft.target === 'github' && !received.current?.localMode;
  const [text, setText] = useState(draft.text);
  const cancel = (): void => { prefs.composer = undefined; save(); renderFiles([draft.path]); };
  const send = (pending: boolean, intent: Intent = 'ask'): void => {
    if (!draft.text.trim() || sending.has('composer')) return;
    sending.add('composer');
    ui.sentPending = pending;
    $('error').textContent = '';
    renderFiles([draft.path]);
    const where = { form: 'composer', path: draft.path, side: draft.side, startLine: draft.start, endLine: draft.end, text: draft.text } as const;
    post(github ? { action: 'github-comment', pending, ...where } : { action: 'comment', intent, ...where, ...draft.columns ? { columns: draft.columns } : {} });
  };
  const submit = (): void => { send(true); };
  const selection: LineRange = { path: draft.path, side: draft.side, startLine: draft.start, endLine: draft.end };
  const file = received.files?.find((item) => item.path === selection.path);
  const covered = file ? selectedReadIds(file, selection) : undefined;
  const onDraft = (value: string): void => { draft.text = value; save(); setText(value); };
  const original = draft.side === 'new' ? selectedText(draft.path, draft.start, draft.end) : undefined;
  return <>
    <div className="strip">
      <span className="title">New comment</span>
      <TargetToggle target={draft.target} pick={(value) => { draft.target = value; ui.focusNext = 'composer'; save(); renderFiles([draft.path]); }} />
      {original === undefined ? null : <Button label="Suggest change" className="quiet small" title={`Start a suggestion from these lines. On ${hostName()} it becomes a change the author can commit.`} onClick={() => {
        draft.text = (draft.text.trim() ? draft.text.replace(/\s*$/u, '\n\n') : '') + '```suggestion\n' + original + '\n```\n';
        ui.focusNext = 'composer';
        save();
        renderFiles([draft.path]);
      }} />}
      <span className="gap" />
      {received.diffRange.kind === 'all' ? <label className="check" title="Collapse these lines. When every change in the file is read, the file is marked Viewed.">
        <input type="checkbox" defaultChecked={covered !== undefined} onChange={(event) => {
          const checked = event.currentTarget.checked;
          if (checked) {
            const done = !!file && !received.viewed.has(file.path) && fullyRead(file, [...received.readRanges, selection]);
            received.readRanges = [...received.readRanges, { id: 'pending', ...selection }];
            if (done) markViewed(selection.path, true);
            post({ action: 'read', ...selection, viewed: done });
          } else if (covered) unmarkRead(covered);
          if (checked && !draft.text.trim()) prefs.composer = undefined;
          save();
          renderFiles([selection.path]);
        }} />Viewed
      </label> : null}
    </div>
    <Mount make={() => [github ? githubField('composer', draft.text, `Comment on ${hostName()}`, onDraft, submit, cancel)
      : textarea('composer', draft.text, draft.columns ? 'Ask about the marked text' : 'Ask about these lines', onDraft, submit, cancel)]} />
    {github ? <GitHubSend form="composer" cancel={cancel} send={(pending) => { send(pending); }} /> : <AgentSend form="composer" text={text} cancel={cancel} send={(intent) => { send(true, intent); }} />}
  </>;
}

export function openFileComposer(path: string): void {
  const before = prefs.fileComposer?.path;
  if (before !== path) prefs.fileComposer = { path, text: '' };
  collapsed.set(path, false);
  ui.focusNext = 'file-composer';
  save();
  renderFiles([before, path]);
}

/** A new comment about a whole file: Local, where Claude answers it or changes the code, or On GitHub, like a comment on lines. */
export function FileComposerBox({ draft }: { readonly draft: FileComposer }): ReactNode {
  const github = draft.target === 'github' && !received.current?.localMode;
  const [text, setText] = useState(draft.text);
  const cancel = (): void => { prefs.fileComposer = undefined; save(); renderFiles([draft.path]); };
  const send = (intent: Intent, pending = true): void => {
    if (!draft.text.trim() || sending.has('file-composer')) return;
    sending.add('file-composer');
    ui.sentPending = pending;
    $('error').textContent = '';
    renderFiles([draft.path]);
    post(github ? { action: 'github-file-comment', form: 'file-composer', path: draft.path, text: draft.text, pending }
      : { action: 'file-comment', form: 'file-composer', path: draft.path, text: draft.text, intent });
  };
  const onDraft = (value: string): void => { draft.text = value; save(); setText(value); };
  return <div className={draftClass(github)}>
    <div className="strip">
      <span className="title">New comment</span>
      <TargetToggle target={draft.target} pick={(value) => { draft.target = value; ui.focusNext = 'file-composer'; save(); renderFiles([draft.path]); }} />
      <span className="gap" />
      <span className="muted">Whole file</span>
    </div>
    <Mount make={() => [github ? githubField('file-composer', draft.text, `Comment on ${hostName()}`, onDraft, () => { send('ask'); }, cancel)
      : textarea('file-composer', draft.text, 'Ask about this file', onDraft, () => { send('ask'); }, cancel)]} />
    {github ? <GitHubSend form="file-composer" cancel={cancel} send={(pending) => { send('ask', pending); }} /> : <AgentSend form="file-composer" text={text} cancel={cancel} send={(intent) => { send(intent); }} />}
  </div>;
}
