/** Agent context size and the connect menu. */
import { icons } from '../../icons.js';
import type { OverviewState } from '../../protocol.js';
import { $, button, el, icon, relativeTime } from '../dom.js';
import { closeMenu, isMenuOpen, type MenuEntry, openMenu, openPanel, openSearchMenu, redrawMenus } from '../Menu.js';
import { askInMenu } from '../menus.js';
import { received } from '../state.js';
import { showNotice } from '../status.js';
import { post } from '../transport.js';

/** Tokens in a few digits, such as 62k or 1.2M. */
export function tokenCount(tokens: number): string {
  return tokens >= 1_000_000 ? (tokens / 1_000_000).toFixed(1).replace(/\.0$/u, '') + 'M' : tokens >= 1000 ? Math.round(tokens / 1000) + 'k' : String(tokens);
}

/** Share of the window from which the meter warns that every run re-reads a large conversation. */
const largeContext = 0.5;

/** How full the PR's Claude conversation is, as a meter that opens the menu to start fresh or compact. */
export function renderContextButton(claude: OverviewState['claude']): void {
  const { context } = claude;
  const button = $('context');
  button.parentElement?.toggleAttribute('hidden', context === undefined);
  if (context === undefined) { closeMenu('context'); return; }
  const share = context.window ? Math.min(1, context.tokens / context.window) : undefined;
  const bar = el('span', 'bar');
  const fill = el('span');
  fill.style.width = (share ?? 0) * 100 + '%';
  bar.append(fill);
  button.replaceChildren(...share === undefined ? [] : [bar], tokenCount(context.tokens) + ' tokens');
  button.classList.toggle('large', share !== undefined && share >= largeContext);
  button.setAttribute('aria-label', 'Claude\'s context: ' + context.tokens + ' tokens' + (context.window ? ' of ' + context.window : ''));
  button.dataset.tip = 'Claude\'s context after its last run' + (context.window ? ', of ' + tokenCount(context.window) + ' tokens' : '') + '. Every run re-reads it';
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
export function renderConnectButton(link: OverviewState['claude']['link']): void {
  const connect = $('connect');
  connect.parentElement?.toggleAttribute('hidden', link === undefined);
  if (link === undefined) return;
  const label = link.terminal ? 'Open in terminal' : link.delivering ? 'Switch conversation' : 'Connect Claude';
  if (connect.dataset.label !== label) {
    connect.dataset.label = label;
    connect.replaceChildren(el('span', 'range-text', label), icon(icons.chevronDown));
  }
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

export function renderConnectMenu(): void {
  if (received.connectView === 'choices' || received.connectView === 'resume') { redrawMenus(); return; }
  if (received.connectView === 'preparing') {
    const list = el('div', 'picker-list');
    list.append(el('div', 'muted picker-note', 'Preparing Claude…'));
    connectPanel.replaceChildren(list);
    return;
  }
  const command = (text: string, which: 'reload' | 'connect'): HTMLElement => {
    const row = el('div', 'row connect-command');
    const copy = button('Copy', () => { post({ action: 'copy-connect', command: which }); copy.textContent = 'Copied'; }, 'small');
    row.append(el('code', 'gap', text), copy);
    return row;
  };
  const list = el('div', 'picker-list');
  list.append(el('p', 'ask-text', 'In the Claude terminal, run:'), command('/reload-plugins --force', 'reload'), command('/diffguide:connect', 'connect'),
    el('div', 'muted picker-note', 'Waiting for connection…'));
  connectPanel.replaceChildren(list);
}

/** Close the connect steps when preparing them failed. */
export function connectFailed(): void {
  if (received.connectView === 'preparing' && isMenuOpen('connect')) closeMenu('connect');
}
