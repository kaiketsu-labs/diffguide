/** The header, the merge menu and the Conversation tab's description and rail, drawn by React from the page's state into the elements `html.ts` leaves for them. */
import { type ReactNode, useSyncExternalStore } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import type { OverviewState } from '../../protocol.js';
import { $ } from '../dom.js';
import { AgentPanel } from '../claude/panel.js';
import { closeReviewForm } from '../review/finish.js';
import { received, ui } from '../state.js';
import { followConnection } from './connect.js';
import { Description, LinkedChanges, Rail } from './Details.js';
import { Head } from './Head.js';
import { keepMergeState } from './merge.js';
import { MergeStatus } from './MergeMenu.js';
import { followSync, SyncAsk } from './sync.js';
import { headerVersion, notifyHeader, subscribeHeader } from './store.js';

function Header(): ReactNode {
  useSyncExternalStore(subscribeHeader, headerVersion);
  const state = received.current;
  if (!state) return null;
  return <>
    {createPortal(<Head state={state} />, $('head'))}
    {createPortal(<MergeStatus state={state} />, $('status-anchor'))}
    {createPortal(<Description state={state} />, $('description'))}
    {createPortal(<LinkedChanges state={state} />, $('linked'))}
    {createPortal(<Rail state={state} />, $('rail'))}
    {createPortal(<SyncAsk state={state} />, $('sync-ask'))}
    {createPortal(<AgentPanel state={state} />, $('agent-panel'))}
  </>;
}

/** Start drawing the header; it shows once the first state arrives. */
export function mountHeader(): void {
  const host = document.createElement('div');
  host.hidden = true;
  document.body.append(host);
  flushSync(() => { createRoot(host).render(<Header />); });
}

/** The page has a new state: what depends on it outside the components follows, then the header draws it. */
export function updateHeader(state: OverviewState): void {
  followSync(state);
  if (!state.claude.running) ui.stoppingClaude = false;
  followConnection(state.claude);
  if (state.details) keepMergeState(state.details);
  if (state.details?.open !== true) closeReviewForm();
  notifyHeader();
}
