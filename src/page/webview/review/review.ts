/** Review cards: findings, live progress, lanes and usage. */
import type { AgentStep } from '../../../core/agent.js';
import { type Finding, type Reviewer, reviewers } from '../../../core/contracts.js';
import { type DropReason, reviewerInfo, type ReviewLane, type ReviewLaneItem, type ReviewLive, type ReviewStage, reviewStages, type ReviewUsage, type ReviewView } from '../../../core/review.js';
import { icons } from '../../icons.js';
import { $, agentButton, el, icon, setTip, stateIcon, timeLabel, titled } from '../dom.js';
import { jump } from '../files/table.js';
import { tokenCount } from '../header/connect.js';
import { closeMenu, openPanel, rowCheck } from '../Menu.js';
import { askInMenu } from '../menus.js';
import { collapsed, received, save, ui } from '../state.js';
import { elapsed, stepLog } from '../status.js';
import { allThreads, localThreads } from '../threads/model.js';
import { strip } from '../threads/threadBox.js';
import { post } from '../transport.js';
import type { Thread, ThreadKind } from '../types.js';

export function threadKind(thread: Thread): ThreadKind {
  return thread.source === 'github' ? 'github' : thread.origin ?? 'local';
}

/** A tag per code review agent that raised a finding. */
export function agentTags(names: readonly Reviewer[]): HTMLElement[] {
  return names.map((name) => {
    const tag = el('span', 'agent-tag');
    tag.append(icon(icons[name]), reviewerInfo[name].label);
    return tag;
  });
}

const findingSeverityLabels: Record<Finding['severity'], string> = { high: 'High', medium: 'Medium', low: 'Low' };
const evidenceLabels: Record<Finding['evidence'], [string, string]> = {
  tested: ['Tested', 'A test the reviewer ran shows it.'],
  rewritten: ['Rewritten', 'A simpler version the reviewer wrote passes the tests.'],
  traced: ['Traced', 'The reviewer traced it through the code.'],
  cited: ['Cited', 'A rule or existing code the reviewer quotes backs it.'],
};

/** A finding's severity and how it was proven. */
export function findingMarks({ severity, evidence }: Pick<Finding, 'severity' | 'evidence'>): HTMLElement[] {
  const [label, tip] = evidenceLabels[evidence];
  return [el('span', 'sev ' + severity, findingSeverityLabels[severity]), titled(el('span', 'ev ' + evidence, label), tip)];
}

/** A place such as `src/a/b.ts:12` as `<prefix>-folder` and `<prefix>-file` spans, so a narrow box can cut the folders first. */
export function folderAndFile(place: string, prefix: string): [HTMLElement, HTMLElement] {
  const cut = place.lastIndexOf('/') + 1;
  const folder = el('span', prefix + '-folder');
  folder.append(el('bdi', '', place.slice(0, cut)));
  return [folder, el('span', prefix + '-file', place.slice(cut))];
}

/** A finding's place; a narrow card moves it to its own line, where the folders give way first. */
function findingWhere(path: string, line: number): HTMLElement {
  const node = titled(el('span', 'finding-where'), path + ':' + line);
  node.append(...folderAndFile(path + ':' + line, 'finding'));
  return node;
}

const dropLabels: Record<DropReason, [string, string]> = {
  'over-cap': ['Over cap', 'Proven, ranked below the top 10'],
  refuted: ['Refuted', 'Verification disproved it'],
  unconfirmed: ['Unconfirmed', 'Verification could not prove or disprove it'],
  duplicate: ['Duplicate', 'Merged into another finding'],
  'out-of-scope': ['Out of scope', 'Style, speculation or preference'],
  unplaced: ['Not placed', 'Its lines are not in the diff'],
};

/** The run the agent panel shows: one that runs, was stopped or failed. A finished run shows as the summary above the files instead. */
export function shownRun(review: ReviewView | undefined): ReviewLive | undefined {
  return review?.running || review?.error !== undefined ? review?.live : undefined;
}

/** A running, stopped or failed review in the agent panel, and its summary above the files once done: findings by rank, who ran, and every dropped candidate with its reason. */
function renderReviewCard(): void {
  const card = $('review-card');
  const review = received.current?.review;
  const result = review?.result;
  const live = shownRun(review);
  $('claude-review').replaceChildren(...live === undefined || review === undefined ? [] : reviewLiveBody(live, review.running, review.error));
  card.hidden = result === undefined || review?.running === true;
  if (result === undefined || review?.running) { card.replaceChildren(); return; }
  const box = el('details', 'thread review review-card');
  box.open = collapsed.get('review-card') !== true;
  box.addEventListener('toggle', () => { collapsed.set('review-card', !box.open); save(); });
  const count = result.findings.length;
  box.append(strip('summary', 'review', 'Claude\'s code review of these changes.', [], `${result.candidates} candidates · ${result.dropped.length} dropped`,
    count === 0 ? 'No findings' : count + (count === 1 ? ' finding' : ' findings')));
  const usage = result.usage === undefined ? undefined : usageChip(result.usage);
  box.querySelector('summary')?.append(...timeLabel(result.createdAt), ...usage ? [usage] : [], clearButton());
  const findings = localThreads().filter((thread) => thread.source === 'local' && thread.origin === 'review' && thread.archived !== true);
  if (findings.length > 0) {
    const open = findings.filter((thread) => !thread.resolved).length;
    const recheck = agentButton('ask', 'Re-check findings', () => post({ action: 'review-recheck' }), false);
    recheck.classList.add('small');
    recheck.disabled = findings.some((thread) => thread.source === 'local' && thread.working !== undefined);
    recheck.title = 'Agent checks each finding against the current code and answers in its thread, without editing. A resolved finding stays resolved only if the agent finds it fixed';
    const row = el('div', 'row review-recheck');
    row.append(el('span', 'gap muted', open === 0 ? 'All findings resolved' : open === 1 ? '1 open finding' : open + ' open findings'), recheck);
    box.append(row);
  }
  const ran = el('div', 'review-ran muted', result.ran.length === 0 ? 'No reviewer ran.' : 'Ran ' + result.ran.map((name) => reviewerInfo[name].label).join(', '));
  for (const { reviewer, reason } of result.skipped) ran.append(el('span', '', ' · Skipped ' + reviewerInfo[reviewer].label + (reason ? ': ' + reason : '')));
  box.append(ran);
  if (count > 0) {
    const list = el('ol', 'finding-list');
    const threads = allThreads();
    for (const finding of result.findings) {
      const thread = threads.find((candidate) => candidate.id === finding.threadId);
      const title = el('button', 'finding-title', finding.title);
      title.disabled = thread === undefined;
      if (thread === undefined) title.title = 'The thread is resolved or gone.';
      title.addEventListener('click', () => { if (thread !== undefined) jump(thread); });
      const item = el('li', thread?.resolved ? 'resolved' : '');
      if (thread?.resolved) title.prepend(stateIcon('done', 'mark', 'Resolved'));
      item.append(el('span', 'sev ' + finding.severity, findingSeverityLabels[finding.severity]), title, el('span', 'finding-agents'), ...findingMarks(finding).slice(1), findingWhere(finding.path, finding.startLine));
      item.querySelector('.finding-agents')?.append(...agentTags(finding.reviewers));
      list.append(item);
    }
    box.append(list);
  }
  if (result.dropped.length > 0) {
    const dropped = el('details', 'review-dropped');
    dropped.open = collapsed.get('review-dropped') === false;
    dropped.addEventListener('toggle', () => { collapsed.set('review-dropped', !dropped.open); save(); });
    const head = el('summary');
    head.append(icon(icons.chevronDown), 'Dropped (' + result.dropped.length + ')');
    dropped.append(head);
    for (const reason of Object.keys(dropLabels) as DropReason[]) {
      const members = result.dropped.filter((item) => item.reason === reason);
      if (members.length === 0) continue;
      const [label, note] = dropLabels[reason];
      const group = el('div', 'drop-group', label);
      group.append(el('span', 'muted', note));
      dropped.append(group);
      for (const item of members) {
        const row = el('div', 'drop');
        const tags = el('span', 'finding-agents');
        tags.append(...agentTags(item.reviewers));
        row.append(el('span', 'drop-claim', item.claim), tags, ...item.why ? [el('span', 'drop-why muted', item.why)] : []);
        dropped.append(row);
      }
    }
    box.append(dropped);
  }
  card.replaceChildren(box);
}

/** Clear in the review card's head, which asks first under the button. */
function clearButton(): HTMLElement {
  const anchor = el('span', 'menu-anchor review-clear');
  const clear = el('button', 'icon-button');
  clear.id = 'review-clear';
  clear.append(icon(icons.close));
  setTip(clear, 'Clear review');
  clear.addEventListener('click', (event) => {
    event.stopPropagation();
    askInMenu('review-clear', 'Clear this review? Findings nobody answered are archived; Show archived brings them back.', 'Clear', () => post({ action: 'review-clear' }));
  });
  anchor.append(clear);
  return anchor;
}

const usageDuration = (ms: number): string => {
  const seconds = Math.round(ms / 1000);
  return seconds >= 3600 ? `${Math.floor(seconds / 3600)}h ${Math.floor(seconds % 3600 / 60)}m` : seconds >= 60 ? `${Math.floor(seconds / 60)}m ${seconds % 60}s` : `${seconds}s`;
};
const usageCost = (cost: number): string => cost > 0 && cost < 0.01 ? '<$0.01' : '$' + cost.toFixed(2);

let usageChips = 0;

/** A review's duration and cost as a chip that opens a popover with turns, list-price cost and tokens per model. */
export function usageChip(usage: ReviewUsage): HTMLButtonElement {
  const popover = el('div', 'usage-popover');
  const summary = el('dl', 'usage-summary');
  for (const [label, value, tip] of [['Duration', usageDuration(usage.durationMs), ''], ['Turns', String(usage.turns), ''], ['Cost', usageCost(usage.cost), 'API list price, not what a subscription bills']] as const) {
    summary.append(el('dt', '', label), titled(el('dd', '', value), tip));
  }
  popover.append(summary, el('div', 'usage-note muted', 'Cost is the API list price.'));
  if (usage.models.length > 0) {
    const table = el('table', 'usage-table');
    const head = el('tr');
    for (const label of ['Model', 'Input', 'Output', 'Cache read', 'Cache write', 'Cost']) head.append(el('th', '', label));
    table.append(head);
    for (const row of usage.models) {
      const line = el('tr');
      line.append(el('td', 'usage-model', row.model));
      for (const tokens of [row.input, row.output, row.cacheRead, row.cacheWrite]) line.append(titled(el('td', '', tokenCount(tokens)), tokens.toLocaleString()));
      line.append(el('td', '', usageCost(row.cost)));
      table.append(line);
    }
    popover.append(table);
  }
  if (usage.agents.length > 0) {
    const table = el('table', 'usage-table');
    const head = el('tr');
    head.append(el('th', '', 'Agent'), titled(el('th', '', 'Cost'), 'Each model\'s cost split by the agents\' share of its tokens, weighted by token price'));
    table.append(head);
    for (const row of usage.agents) {
      const line = el('tr');
      line.append(el('td', '', row.agent === 'orchestrator' ? 'Orchestrator' : reviewerInfo[row.agent].label), el('td', '', usageCost(row.cost)));
      table.append(line);
    }
    popover.append(table);
  }
  const chip = el('button', 'usage-chip', `${usageDuration(usage.durationMs)} · ${usageCost(usage.cost)}`);
  chip.type = 'button';
  chip.id = 'usage-chip-' + ++usageChips;
  chip.setAttribute('aria-haspopup', 'true');
  chip.setAttribute('aria-expanded', 'false');
  titled(chip, 'Time and cost of this review');
  chip.addEventListener('click', (event) => {
    // Inside a card's summary a click would also fold the card.
    event.preventDefault();
    event.stopPropagation();
    // In the body: a folded card hides its content and the agent panel clips what overflows it.
    openPanel({ trigger: chip.id, node: popover, container: document.body, focus: false });
  });
  return chip;
}

const stageLabels: Record<ReviewStage, [string, string]> = {
  triage: ['Triage', 'Claude reads the changes and briefs the reviewers.'],
  candidates: ['Candidates', 'Each reviewer looks for defects.'],
  select: ['Select', 'Claude merges and ranks the candidates.'],
  verify: ['Verify', 'Reviewers prove or refute the top candidates in their own worktrees.'],
  report: ['Report', 'Claude writes up the proven findings.'],
};
const verdictLabels: Record<NonNullable<ReviewLaneItem['verdict']>, string> = { confirmed: 'Confirmed', refuted: 'Refuted', unconfirmed: 'Unconfirmed' };

/** A run's stages and a lane per review agent, under the head the agent panel draws; agents that never started share one line. */
function reviewLiveBody(live: ReviewLive, running: boolean, error: string | undefined): HTMLElement[] {
  const body: HTMLElement[] = [reviewStageBar(live.stage, running)];
  if (!running && error !== undefined && error !== 'Stopped.') body.push(el('div', 'review-error', error));
  const lanes = el('div', 'review-lanes');
  const working = live.lanes.filter((lane) => lane.endedAt === undefined).length;
  // Agent calls already show as lanes, and while agents work the orchestrator only waits for them.
  const orchestratorSteps = live.orchestrator.filter((step) => step.verb !== 'Agent' && step.verb !== 'Task');
  const orchestrator = reviewLane(el('span', 'lane-name', 'Orchestrator'), !running ? 'Stopped' : working > 0 ? `Waiting on ${working} ${working === 1 ? 'reviewer' : 'reviewers'}` : '', running && working === 0, orchestratorSteps, running ? live.startedAt : undefined, running ? 'active' : error === undefined || error === 'Stopped.' ? 'idle' : 'failed');
  orchestrator.classList.add('orchestrator');
  lanes.append(orchestrator);
  const unstarted: Reviewer[] = [];
  for (const [index, reviewer] of live.reviewers.entries()) {
    const lane = live.lanes.find((candidate) => candidate.reviewer === reviewer);
    const [tag] = agentTags([reviewer]);
    if (tag === undefined) continue;
    if (lane === undefined) { unstarted.push(reviewer); continue; }
    const busy = running && lane.endedAt === undefined;
    const node = reviewLane(tag, laneStatus(lane, busy), busy, lane.steps, busy ? lane.startedAt : undefined, busy ? 'active' : lane.failed ? 'failed' : lane.endedAt === undefined ? 'idle' : 'done', lane, (index + 1) * orbPhaseMs);
    lanes.append(node);
  }
  if (unstarted.length > 0) {
    const later = reviewStages.indexOf(live.stage) > reviewStages.indexOf('candidates');
    lanes.append(el('div', 'lane-unstarted muted', (later || !running ? 'Did not run: ' : 'Waiting: ') + unstarted.map((name) => reviewerInfo[name].label).join(', ')));
  }
  return [...body, lanes];
}

const stageIcons: Record<ReviewStage, string> = { triage: icons.triage, candidates: icons.candidates, select: icons.rank, verify: icons.verify, report: icons.report };

function reviewStageBar(stage: ReviewStage, running: boolean): HTMLElement {
  const bar = el('ol', 'review-stages');
  const at = reviewStages.indexOf(stage);
  reviewStages.forEach((name, index) => {
    const [label, tip] = stageLabels[name];
    const state = index < at ? 'done' : index === at ? (running ? 'now' : 'stopped') : 'next';
    // Only the current stage shows its name, so the bar fits the narrow panel; the others name it in their tip.
    const item = titled(el('li', state), label + ': ' + tip);
    const mark = el('span', 'stage-icon');
    mark.append(icon(stageIcons[name]));
    item.append(mark, el('span', 'stage-label', label));
    bar.append(item);
  });
  return bar;
}

function laneStatus(lane: ReviewLane, busy: boolean): string {
  const items = lane.items ?? [];
  if (busy) return lane.phase === 'verification' ? 'Verifying' : 'Finding candidates';
  if (lane.failed) return 'Failed';
  if (lane.phase === 'candidates') return items.length === 0 ? 'No candidates' : items.length + (items.length === 1 ? ' candidate' : ' candidates');
  const count = (verdict: NonNullable<ReviewLaneItem['verdict']>): number => items.filter((item) => item.verdict === verdict).length;
  return `${count('confirmed')} confirmed · ${count('refuted')} refuted` + (count('unconfirmed') ? ` · ${count('unconfirmed')} unconfirmed` : '');
}

/** One lane: who, what it is doing, its latest steps while it works, and what it handed back once done. */
/** Offsets each lane's orb so side-by-side orbs don't move in lockstep. */
const orbPhaseMs = 1370;

function reviewLane(name: HTMLElement, status: string, busy: boolean, steps: readonly AgentStep[], since: number | undefined, state: 'active' | 'done' | 'failed' | 'idle', lane?: ReviewLane, phase = 0): HTMLElement {
  const node = el('div', 'review-lane ' + state);
  const head = el('div', 'lane-head');
  // The running step below carries the orb; the empty icon keeps the lane names aligned.
  const mark = state === 'active' ? el('span', 'state-icon') : stateIcon(state === 'done' ? 'done' : state === 'failed' ? 'failed' : 'idle', state === 'done' ? 'ok' : state === 'failed' ? 'bad' : 'muted');
  head.append(mark, name);
  head.append(el('span', 'gap'), el('span', 'lane-status muted', status));
  if (lane?.endedAt !== undefined) head.append(el('span', 'time', elapsed(lane.startedAt, lane.endedAt)));
  node.append(head);
  if (busy || (state === 'failed' && steps.length > 0)) node.append(stepLog(steps, since, undefined, undefined, true, phase));
  if (lane?.items?.length) {
    const items = el('ul', 'lane-items');
    for (const item of lane.items) {
      const row = el('li');
      if (item.verdict !== undefined) row.append(el('span', 'verdict ' + item.verdict, verdictLabels[item.verdict]));
      if (item.severity !== undefined) row.append(el('span', 'sev ' + item.severity, findingSeverityLabels[item.severity]));
      row.append(el('span', 'lane-item', item.title));
      items.append(row);
    }
    node.append(items);
  }
  return node;
}

/** The review's live and finished cards; the Review button and its reviewer menu are drawn with Claude's menu. */
export function showReview(): void {
  const review = received.current?.review;
  if (review === undefined) { $('claude-review').replaceChildren(); return; }
  ui.reviewPicks = review.picked;
  renderReviewCard();
}

/** The Review button: stop the review while it runs, else start one with the picked reviewers and the focus typed in its menu. */
export function startOrStopReview(): void {
  $('error').textContent = '';
  if (received.current?.review?.running) post({ action: 'review-stop' });
  else {
    const focus = ui.reviewFocus.trim();
    post({ action: 'review', reviewers: ui.reviewPicks ?? reviewers, ...focus ? { focus } : {} });
    ui.reviewFocus = '';
    closeMenu('review-pick');
  }
}

/** The review's stage while it runs, or that it failed, for the Claude chip. */
export function reviewStatus(): string | undefined {
  const review = received.current?.review;
  return review?.running ? 'Review · ' + stageLabels[review.live?.stage ?? 'triage'][0] : review?.error ? 'Review failed' : undefined;
}

/** Which reviewers Claude runs, and what it should look at first. */
export function openReviewMenu(): void {
  const rows = reviewers.map((name) => {
    const row = el('label', 'picker-row');
    const box = el('input');
    box.type = 'checkbox';
    box.checked = ui.reviewPicks?.includes(name) === true;
    box.addEventListener('change', () => {
      ui.reviewPicks = reviewers.filter((other) => other === name ? box.checked : ui.reviewPicks?.includes(other) === true);
      post({ action: 'review-pick', reviewers: ui.reviewPicks });
    });
    const text = el('span', 'text');
    text.append(reviewerInfo[name].label, el('span', 'muted', reviewerInfo[name].description));
    row.append(box, rowCheck(), text);
    return row;
  });
  const focus = el('textarea', 'review-focus');
  focus.id = 'review-focus';
  focus.rows = 2;
  focus.placeholder = 'Anything to look at first? Optional';
  focus.setAttribute('aria-label', 'Focus');
  focus.value = ui.reviewFocus;
  focus.addEventListener('input', () => { ui.reviewFocus = focus.value; });
  const list = el('div', 'picker-list');
  list.append(el('div', 'muted picker-note', 'Reviewers'), ...rows, el('div', 'muted picker-note', 'Remembered for this repository.'), el('div', 'muted picker-note', 'Focus'), focus);
  const node = el('div', 'picker toolbar-menu review-menu');
  node.append(list);
  openPanel({ trigger: 'review-pick', node });
}
