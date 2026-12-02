/** Feeds the Guide tab: works out each step's input from the state and hands it to GuideView. */
import { buildGuide, type GuideGroup, type GuideStep, stepSpans } from '../../../core/prAnalysis.js';
import { $ } from '../dom.js';
import { type StepEntry, guideShows, showGuide, updateSteps } from './GuideView.js';
import { received, ui } from '../state.js';
import { guideOwners, spanDiff, stepCollapsed, stepViewed } from './model.js';

const stepKeys = new Map<string, string>();
let drawCount = 0;
/** The groups the page shows now; steps are redrawn one by one only while these stay the same. */
let laidOut: readonly GuideGroup[] | undefined;

/** The guided layout: Claude's steps by severity, each a chapter with its note beside the diff and a Viewed checkbox. */
export function renderGuide(only?: readonly (string | undefined)[] | 'state'): void {
  const container = $('files');
  const result = received.current?.analysis.result;
  if (!received.files || !result) return;
  const shownFiles = received.files;
  received.guide ??= buildGuide(result, shownFiles);
  const groups = received.guide;
  const steps = groups.flatMap((group) => group.steps);
  const spans = stepSpans(groups, shownFiles);
  const parts = new Map(steps.flatMap((step) => {
    const file = shownFiles.find((item) => item.path === step.path);
    return file ? [[step.key, spanDiff(file, spans.get(step.key) ?? [])] as const] : [];
  }));
  const owners = guideOwners(groups, parts);
  const chapters = groups.filter((group) => group.severity !== 'unclassified').flatMap((group) => group.steps);
  const trivial = new Set(groups.filter((group) => group.severity === 'trivial').flatMap((group) => group.steps.map((step) => step.key)));
  const keyOf = (step: GuideStep): string => JSON.stringify([stepViewed(step), stepCollapsed(step, trivial.has(step.key)), received.readRanges.filter((marked) => marked.path === step.path), received.current?.local?.[step.path] ?? null,
    owners.threads.get(step.key) ?? [], owners.notes.get(step.key) ?? null, owners.draft === step.key ? [ui.author, received.current?.details?.pendingComments] : null]);
  const entry = (step: GuideStep): StepEntry => {
    stepKeys.set(step.key, keyOf(step));
    const number = chapters.indexOf(step) + 1;
    return {
      step, where: number > 0 ? { number, total: chapters.length } : undefined, part: parts.get(step.key), spans: spans.get(step.key) ?? [], threads: owners.threads.get(step.key) ?? [],
      note: owners.notes.get(step.key), hasDraft: owners.draft === step.key, trivial: trivial.has(step.key), version: String(++drawCount),
    };
  };
  const targets = only === 'state' ? steps.filter((step) => stepKeys.get(step.key) !== keyOf(step))
    : only ? steps.filter((step) => only.includes(step.path)) : undefined;
  if (targets && laidOut === groups && guideShows(steps.map((step) => step.key))) updateSteps(targets.map(entry));
  else {
    stepKeys.clear();
    laidOut = groups;
    showGuide(container, { result, groups }, new Map(steps.map((step) => [step.key, entry(step)])));
  }
  $('file-nav').replaceChildren();
}
