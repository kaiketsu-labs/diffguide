/** Claude's question about a sync, above every tab, and the notice offering Undo after Claude merged one. */
import type { ReactNode } from 'react';
import type { OverviewState } from '../../protocol.js';
import { $ } from '../dom.js';
import { setSyncUndo } from '../status.js';
import { post } from '../transport.js';
import { AnswerForm } from './parts.js';
import { notifyHeader } from './store.js';

/** The state the question was answered or dismissed on; it stays hidden until the extension sends the next one. */
let answeredOn: OverviewState | undefined;

export function followSync(state: OverviewState): void {
  setSyncUndo(state.syncUndo);
}

export function SyncAsk({ state }: { readonly state: OverviewState }): ReactNode {
  const question = state.claude.running || answeredOn === state ? undefined : state.syncQuestion;
  if (question === undefined) return null;
  const done = (): void => { answeredOn = state; notifyHeader(); };
  return <AnswerForm id="sync" title="Claude needs your input to sync" question={question} placeholder="Your answer" note="Your checkout stays as it was until Claude finishes." sendLabel="Sync"
    onSend={(text) => { $('error').textContent = ''; post({ action: 'sync', text }); done(); }} onCancel={() => { done(); post({ action: 'dismiss-sync-question' }); }} />;
}
