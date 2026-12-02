/** Page menus: the details picker and confirm-in-place questions. */
import type { ChangeRequestDetails, PickerOptions } from '../../core/forge.js';
import type { PickTarget } from '../protocol.js';
import { $, button, el, labels } from './dom.js';
import { closeMenu, isMenuOpen, openPanel, openSearchMenu, rowCheck, type SearchItem } from './Menu.js';
import { received, ui } from './state.js';
import { changePullRequest } from './status.js';
import { post } from './transport.js';
import type { Ask } from './types.js';

/** One row of a picker; `key` keeps a user and a team with the same name apart. */
interface PickerItem { readonly key: string; readonly text: string; readonly note?: string; readonly color?: string; readonly description?: string }
const pickerPlaceholders: Record<PickTarget, string> = { reviewers: 'Filter people and teams', assignees: 'Filter people', labels: 'Filter labels', milestone: 'Filter milestones' };

function pickedKeys(what: PickTarget, details: ChangeRequestDetails): Set<string> {
  if (what === 'milestone') return new Set(details.milestone === undefined ? [] : [String(details.milestone.number)]);
  if (what === 'labels') return new Set(details.labels.map((label) => label.name));
  if (what === 'assignees') return new Set(details.assignees);
  return new Set(details.reviewers.filter((reviewer) => reviewer.state === 'requested' || reviewer.rerequested === true).map((reviewer) => reviewer.team === undefined ? 'user:' + reviewer.name : 'team:' + reviewer.team));
}

/** The repository's choices plus whatever the PR already has, so current values stay removable. */
function pickerItems(what: PickTarget, details: ChangeRequestDetails, options: PickerOptions): PickerItem[] {
  if (what === 'milestone') {
    const all = new Map([...details.milestone === undefined ? [] : [details.milestone], ...options.milestones].map((milestone) => [milestone.number, milestone]));
    return [...all.values()].map((milestone) => ({ key: String(milestone.number), text: milestone.title }));
  }
  if (what === 'labels') {
    const byName = new Map([...details.labels, ...options.labels].map((label) => [label.name, label]));
    return [...byName.values()].map((label) => ({ key: label.name, text: label.name, color: label.color, ...(label.description === undefined ? {} : { description: label.description }) }));
  }
  if (what === 'assignees') return [...new Set([...details.assignees, ...options.users])].map((login) => ({ key: login, text: login }));
  const users = details.reviewers.filter((reviewer) => reviewer.team === undefined);
  const teams = details.reviewers.flatMap((reviewer) => reviewer.team === undefined ? [] : [{ name: reviewer.name, slug: reviewer.team }]);
  const userItems = [...new Set([...users.map((reviewer) => reviewer.name), ...options.users])].map((login): PickerItem => {
    const state = users.find((reviewer) => reviewer.name === login)?.state;
    return { key: 'user:' + login, text: login, ...(state === undefined || state === 'requested' ? {} : { note: labels[state][2] }) };
  });
  const teamItems = [...teams, ...options.teams.filter((team) => !teams.some((entry) => entry.slug === team.slug))]
    .map((team): PickerItem => ({ key: 'team:' + team.slug, text: team.name, note: 'Team' }));
  return [...userItems, ...teamItems];
}

/** The picker under a details section's head; it saves on close when the picks changed, unless Escape closed it. */
export function openPicker(what: PickTarget): void {
  const details = received.current?.details;
  const trigger = 'pick-' + what;
  if (!details?.canEdit || ui.busy) { closeMenu(trigger); return; }
  const initial = [...pickedKeys(what, details)];
  const head = $(trigger).closest('.section-head') ?? $(trigger);
  const section = head.closest('section');
  openSearchMenu({
    // 28px below the section's top, where the picker sat before Base UI placed it.
    trigger, anchor: head, align: 'start', gap: 28 - (head.getBoundingClientRect().bottom - (section ?? head).getBoundingClientRect().top), placeholder: pickerPlaceholders[what], initial, multiple: what !== 'milestone',
    ...section instanceof HTMLElement ? { container: section } : {},
    items: (filter) => pickerRows(what, new Set(initial), filter),
    note: (filter, shown) => ui.pickerError ? 'Could not load choices: ' + ui.pickerError : ui.pickerOptions === undefined ? 'Loading…' : shown ? '' : filter.trim() ? 'No matches.' : 'Nothing to pick.',
    done: (picked, escaped) => {
      if (escaped || (picked.length === initial.length && picked.every((key) => initial.includes(key)))) return;
      const prefixed = (prefix: string): string[] => picked.filter((key) => key.startsWith(prefix)).map((key) => key.slice(prefix.length));
      changePullRequest(what === 'reviewers' ? { action: 'pick', what, values: prefixed('user:'), teams: prefixed('team:') } : { action: 'pick', what, values: [...picked], teams: [] });
    },
  });
  if (isMenuOpen(trigger)) post({ action: 'picker-options' });
}

/** The picker's rows matching `filter`, what the PR already has first. */
function pickerRows(what: PickTarget, initial: ReadonlySet<string>, filter: string): SearchItem[] {
  const details = received.current?.details;
  if (!details) return [];
  const query = filter.trim().toLowerCase();
  return pickerItems(what, details, ui.pickerOptions ?? { users: [], teams: [], labels: [], milestones: [] })
    .filter((item) => !query || [item.text, item.key.replace(/^(?:user|team):/u, '')].some((text) => text.toLowerCase().includes(query)))
    .sort((a, b) => Number(initial.has(b.key)) - Number(initial.has(a.key)))
    .map((item): SearchItem => {
      const note = item.note === undefined ? [] : [el('span', 'muted', item.note)];
      if (item.color === undefined) return { key: item.key, cells: [rowCheck(), el('span', 'text', item.text), ...note] };
      const label = el('span', 'picker-label');
      label.style.setProperty('--label', '#' + item.color);
      label.append(rowCheck(), el('span', 'dot'), el('span', 'text', item.text), ...item.description ? [el('span', 'muted picker-description', item.description)] : []);
      return { key: item.key, cells: [label, ...note], ...item.description ? { title: item.description } : {} };
    });
}

/** Show `next` in place of what asked it, until its confirm button or Cancel. */
export function askInline(next: Ask): void {
  const before = ui.asking;
  ui.asking = next;
  before?.redraw();
  next.redraw();
  document.querySelector<HTMLElement>('.ask-row button')?.focus();
}

export function stopAsking(): void {
  const before = ui.asking;
  ui.asking = undefined;
  before?.redraw();
}

/** The question on the left, Cancel and the confirm button on the right. */
export function askRow(ask: Ask): HTMLElement {
  const row = el('div', 'row ask-row');
  const confirm = button(ask.label, () => { stopAsking(); ask.send(); }, 'primary');
  confirm.dataset.prAction = '';
  confirm.disabled = ui.busy;
  const buttons = el('span', 'ask-buttons');
  buttons.append(button('Cancel', stopAsking, 'quiet'), confirm);
  row.append(el('span', 'muted gap', ask.question), buttons);
  return row;
}

/**
 * A question in a panel under the button `trigger`, for buttons with no row to show it in.
 * `fromMenu` when a menu open on the same button asks it: the question takes the menu's place instead of closing it.
 */
export function askInMenu(trigger: string, question: string, label: string, send: () => void, fromMenu = false, align: 'start' | 'end' = 'end'): void {
  const confirm = button(label, () => { closeMenu(trigger); send(); }, 'primary');
  confirm.disabled = ui.busy;
  const row = el('div', 'row ask-actions');
  row.append(button('Cancel', () => closeMenu(trigger), 'quiet'), confirm);
  const list = el('div', 'picker-list');
  list.append(el('p', 'ask-text', question), row);
  const node = el('div', 'picker toolbar-menu ask-menu');
  node.append(list);
  openPanel({ trigger, node, align }, fromMenu);
}
