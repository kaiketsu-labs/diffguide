/** Agent context size and the connect menu. */
import { icons } from '../../icons.js';
import type { OverviewState } from '../../protocol.js';
import { type ReactNode, useState } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { el, icon, relativeTime } from '../dom.js';
import { closeMenu, isMenuOpen, type MenuEntry, openMenu, openPanel, openSearchMenu, redrawMenus } from '../Menu.js';
import { askInMenu } from '../menus.js';
import { received } from '../state.js';
import { showNotice } from '../status.js';
import { post } from '../transport.js';
import { Icon } from './parts.js';

/** Tokens in a few digits, such as 62k or 1.2M. */
export function tokenCount(tokens: number): string {
  return tokens >= 1_000_000 ? (tokens / 1_000_000).toFixed(1).replace(/\.0$/u, '') + 'M' : tokens >= 1000 ? Math.round(tokens / 1000) + 'k' : String(tokens);
}

/** Share of the window from which the meter warns that every run re-reads a large conversation. */
const largeContext = 0.5;

/** How full the PR's Claude conversation is, as a meter that opens the menu to start fresh or compact. */
export function ContextButton({ claude }: { readonly claude: OverviewState['claude'] }): ReactNode {
  const { context } = claude;
  const share = context?.window ? Math.min(1, context.tokens / context.window) : undefined;
  return <span className="menu-anchor" hidden={context === undefined}>
    <button id="context" className={'quiet small context-button' + (share !== undefined && share >= largeContext ? ' large' : '')} aria-haspopup="true" aria-expanded="false" onClick={openContextMenu}
      {...context === undefined ? {} : {
        'aria-label': 'Claude\'s context: ' + context.tokens + ' tokens' + (context.window ? ' of ' + context.window : ''),
        'data-tip': 'Claude\'s context after its last run' + (context.window ? ', of ' + tokenCount(context.window) + ' tokens' : '') + '. Every run re-reads it',
      }}>
      {share === undefined ? null : <span className="bar"><span style={{ width: share * 100 + '%' }} /></span>}
      {context === undefined ? null : tokenCount(context.tokens) + ' tokens'}
    </button>
  </span>;
}

export function openContextMenu(): void {
  if (!received.current?.claude.context) return;
  openMenu({ trigger: 'context', align: 'start', className: 'context-menu', entries: contextEntries });
}

function contextEntries(): MenuEntry[] {
  const context = received.current?.claude.context;
  if (!context) return [];
  const note: MenuEntry = { kind: 'note', text: tokenCount(context.tokens) + (context.window ? ' of ' + tokenCount(context.window) : '') + ' tokens after the last run' };
  // A connected conversation is the user's own: they start fresh or compact it in its terminal.
  if (received.current?.claude.link !== undefined) return [note];
  const running = received.current?.claude.running === true;
  const busy = running ? { disabled: true, title: 'Claude is working on this PR' } : {};
  return [
    note,
    { ...connectRow(icons.reopen, 'New conversation', 'Claude forgets this PR\'s earlier runs. Each comment still sends its thread', () => {
      askInMenu('context', 'Start a new conversation on the next comment? Claude forgets what it learned in earlier runs.', 'Start new', () => post({ action: 'new-conversation' }), true, 'start');
    }), ...busy },
    { ...connectRow(icons.summarize, 'Compact', 'Claude summarizes the conversation and keeps going', () => { post({ action: 'compact' }); }), ...busy },
  ];
}

/** The Claude button where you connect a conversation yourself; the terminal button is for a PR's own Claude. */
export function ConnectButton({ link }: { readonly link: OverviewState['claude']['link'] }): ReactNode {
  return <span className="menu-anchor" hidden={link === undefined}>
    <button id="connect" className="range-button" aria-haspopup="true" aria-expanded="false" onClick={openConnectMenu}>
      {link === undefined ? null : <><span className="range-text">{link.terminal ? 'Open in terminal' : link.delivering ? 'Switch conversation' : 'Connect Claude'}</span><Icon svg={icons.chevronDown} /></>}
    </button>
  </span>;
}

/** The menus that depend on Claude's connection follow its state: the context menu goes with the meter, the connect menu closes once connected. */
export function followConnection(claude: OverviewState['claude']): void {
  const { link } = claude;
  if (claude.context === undefined) closeMenu('context');
  if (link === undefined) return;
  if (received.connectView === 'running' && link.delivering) {
    received.connectView = 'choices';
    closeMenu('connect');
    showNotice({ text: 'Claude connected.' });
  } else if (received.connectView === 'choices') renderConnectMenu();
}

export function openConnectMenu(): void {
  received.connectView = 'choices';
  openMenu({ trigger: 'connect', align: 'start', className: 'connect-menu', entries: connectChoices });
}

/** A Connect menu row: an icon, the action and a one-line hint under it. */
function connectRow(svg: string | undefined, label: string, hint: string, run: () => void): MenuEntry & { kind: 'action' } {
  return { kind: 'action', className: 'connect-row', button: true, cells: [...svg === undefined ? [] : [icon(svg)], connectText(label, hint)], run };
}

function connectText(label: string, hint: string): HTMLElement {
  const text = el('span', 'connect-text');
  text.append(el('span', 'connect-name', label), ...hint ? [el('span', 'muted', hint)] : []);
  return text;
}

const choose = (how: 'show' | 'new' | 'copy' | 'resume', session?: string): void => {
  post(session === undefined ? { action: 'connect-claude', how } : { action: 'connect-claude', how: 'resume', session });
};

function connectChoices(): MenuEntry[] {
  const link = received.current?.claude.link;
  const switching = link?.terminal === true || link?.delivering === true;
  return [
    ...link?.terminal ? [connectRow(icons.terminal, 'Show terminal', 'The terminal of the connected conversation', () => choose('show')), { kind: 'divider' } as const, { kind: 'note', text: 'Switch conversation' } as const] : [],
    connectRow(icons.terminal, 'New conversation', 'Starts Claude in a VS Code terminal', () => choose('new')),
    connectRow(icons.earlier, 'Resume a conversation…', "Pick one of this folder's conversations", openResumeMenu),
    connectRow(icons.copy, 'Copy command', switching ? 'Start a new conversation in another terminal app' : 'Start Claude in another terminal app', () => choose('copy')),
    { kind: 'divider' },
    { kind: 'note', text: 'Claude already running' },
    connectRow(icons.link, 'Connect running Claude', 'Two commands to run in its terminal', () => {
      received.connectView = 'preparing';
      renderConnectMenu();
      openPanel({ trigger: 'connect', align: 'start', node: connectPanel }, true);
      post({ action: 'connect-claude', how: 'running' });
    }),
  ];
}

/** This folder's conversations to resume, filtered by title and branch. */
function openResumeMenu(): void {
  received.connectView = 'resume';
  received.conversations = undefined;
  openSearchMenu({
    trigger: 'connect', align: 'start', className: 'toolbar-menu connect-menu', placeholder: 'Filter conversations',
    items: (filter) => {
      const query = filter.trim().toLowerCase();
      const found = typeof received.conversations === 'string' || received.conversations === undefined ? [] : received.conversations
        .filter((conversation) => !query || (conversation.title + ' ' + conversation.branch).toLowerCase().includes(query));
      return [...found.map((conversation) => ({ key: conversation.id, className: 'connect-row', cells: [connectText(conversation.title,
        [conversation.running ? 'Running' : '', relativeTime(new Date(conversation.modifiedAt).toISOString()), conversation.branch].filter(Boolean).join(' · '))] })),
      { key: '', className: 'connect-row', cells: [connectText('All conversations in Claude…', '')] }];
    },
    note: (filter, shown) => typeof received.conversations === 'string' ? 'Could not list conversations: ' + received.conversations : received.conversations === undefined ? 'Loading…'
      : shown > 1 ? '' : filter.trim() ? 'No matches.' : 'No conversations in this folder yet.',
    pick: (session) => { choose('resume', session || undefined); },
  }, true);
  post({ action: 'claude-conversations' });
}

/** The steps that connect a running Claude, which change as the extension prepares them. */
const connectPanel = el('div', 'picker toolbar-menu connect-menu');
const connectSteps = createRoot(connectPanel);

function Command({ text, which }: { readonly text: string; readonly which: 'reload' | 'connect' }): ReactNode {
  const [copied, setCopied] = useState(false);
  return <div className="row connect-command">
    <code className="gap">{text}</code>
    <button className="small" onClick={() => { post({ action: 'copy-connect', command: which }); setCopied(true); }}>{copied ? 'Copied' : 'Copy'}</button>
  </div>;
}

function ConnectSteps(): ReactNode {
  return <div className="picker-list">{received.connectView === 'preparing' ? <div className="muted picker-note">Preparing Claude…</div> : <>
    <p className="ask-text">In the Claude terminal, run:</p>
    <Command text="/reload-plugins --force" which="reload" />
    <Command text="/diffguide:connect" which="connect" />
    <div className="muted picker-note">Waiting for connection…</div>
  </>}</div>;
}

export function renderConnectMenu(): void {
  if (received.connectView === 'choices' || received.connectView === 'resume') { redrawMenus(); return; }
  flushSync(() => { connectSteps.render(<ConnectSteps />); });
}

/** Close the connect steps when preparing them failed. */
export function connectFailed(): void {
  if (received.connectView === 'preparing' && isMenuOpen('connect')) closeMenu('connect');
}
