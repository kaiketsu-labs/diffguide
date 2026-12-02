/** What ticking Viewed does in the guide: marks read lines or files, tells the extension, and redraws. */
import { groupReadMarks, type GuideGroup, type GuideStep } from '../../../core/prAnalysis.js';
import { fullyRead } from '../../../core/readLines.js';
import { markViewed, selectedReadIds, unmarkRead } from '../files/marks.js';
import { renderFiles } from '../files/render.js';
import { collapsed, received, save } from '../state.js';
import { post } from '../transport.js';
import { guideState } from './model.js';

/** Tick or untick every step of a guide section, showing it right away; the extension's next state confirms it. */
export function setGroupViewed(group: GuideGroup, on: boolean): void {
  if (!received.files) return;
  const paths = [...new Set(group.steps.map((step) => step.path))];
  if (on) {
    const marks = groupReadMarks(group, received.files, received.readRanges, received.viewed);
    received.readRanges = [...received.readRanges, ...marks.read.map((marked) => ({ id: 'pending', ...marked }))];
    marks.read.forEach((marked) => post({ action: 'read', ...marked, viewed: false }));
    for (const path of marks.viewed) { markViewed(path, true); post({ action: 'viewed', path, viewed: true }); }
  } else {
    const ids = group.steps.flatMap((step) => {
      const file = received.files?.find((item) => item.path === step.path);
      return file ? step.blocks.flatMap((block) => selectedReadIds(file, block.range) ?? []) : [];
    });
    if (ids.length) unmarkRead([...new Set(ids)]);
    for (const path of paths) if (received.viewed.has(path)) { markViewed(path, false); post({ action: 'viewed', path, viewed: false }); }
  }
  for (const step of group.steps) collapsed.delete(guideState('step', step.key));
  save();
  renderFiles();
}

/** Tick or untick one step: its changes read, and the file Viewed once every change in it is read. */
export function setStepViewed(step: GuideStep, on: boolean): void {
  const file = received.files?.find((item) => item.path === step.path);
  if (!file) return;
  collapsed.delete(guideState('step', step.key));
  if (!step.blocks.length) {
    markViewed(step.path, on);
    post({ action: 'viewed', path: step.path, viewed: on });
  } else if (on) {
    const unread = step.blocks.map((block) => block.range).filter((marked) => selectedReadIds(file, marked) === undefined);
    const done = !received.viewed.has(step.path) && fullyRead(file, [...received.readRanges, ...unread]);
    received.readRanges = [...received.readRanges, ...unread.map((marked) => ({ id: 'pending', ...marked }))];
    if (done) markViewed(step.path, true);
    unread.forEach((marked, index) => post({ action: 'read', ...marked, viewed: done && index === unread.length - 1 }));
  } else {
    unmarkRead([...new Set(step.blocks.flatMap((block) => selectedReadIds(file, block.range) ?? []))]);
    if (received.viewed.has(step.path)) { markViewed(step.path, false); post({ action: 'viewed', path: step.path, viewed: false }); }
  }
  save();
  renderFiles([step.path]);
}
