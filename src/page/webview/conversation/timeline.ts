/** The Conversation card: its state and counts; ConversationView.tsx draws the timeline and the comment form. */
import type { TimelineItem } from '../../../core/forge.js';
import type { GitHubMessageView, GitHubThreadView, OverviewState } from '../../protocol.js';
import { $, el, type StateShape, stateIcon } from '../dom.js';
import { keepView } from '../files/render.js';
import { previewTabs } from '../messages.js';
import { prefs, publishing, received, replies, save, ui } from '../state.js';
import { archiving } from '../threads/model.js';
import { sending } from '../threads/threadBox.js';
import type { CommentPlace } from '../types.js';
import { edits, revealed } from './comment.js';
import { type Entry, showConversation } from './ConversationView.js';

const recentEntries = 6;
/** Notes for the agent being written under a conversation comment, by comment id. */
export const commentAsks = new Map<string, string>();

let conversationStamp = '';
let tick = 0;

/** The Conversation card: comments, reviews, pushes and events, oldest first, and a box for a new comment. */
export function renderConversation(state: OverviewState, force = false): void {
  const pullRequestThreads = state.threads.filter((thread) => thread.scope === 'pullRequest');
  const stamp = JSON.stringify([ui.asking?.key, prefs.conversationFolded, ui.conversationAll, state.conversation, state.conversationError, !!state.details, [...edits], [...revealed], [...previewTabs], [...sending].filter((key) => key === 'conversation' || key.startsWith('edit:') || key.startsWith('comment-ask:')),
    pullRequestThreads, prefs.showArchived, [...commentAsks.keys()], pullRequestThreads.map((thread) => [replies.get(thread.id), publishing.get(thread.id), archiving.get(thread.id)]), state.claude.running,
    (state.github ?? []).map((thread) => [thread.id, thread.location, thread.messages.map((entry) => [entry.id, entry.body])])]);
  if (!force && stamp === conversationStamp) return;
  conversationStamp = stamp;
  const redraw = (): void => { if (received.current) renderConversation(received.current, true); };
  const place = (item: Extract<TimelineItem, { kind: 'comment' | 'review' }>): CommentPlace => ({
    kind: item.kind === 'review' ? 'review' : 'issue',
    redraw,
    quote: (text) => {
      prefs.conversationDraft = (prefs.conversationDraft.trim() ? prefs.conversationDraft.replace(/\s*$/u, '\n\n') : '') + text;
      previewTabs.delete('conversation');
      ui.focusNext = 'conversation';
      save();
      redraw();
    },
  });
  keepView(() => {
    const entries: Entry[] = [];
    let commits: Extract<TimelineItem, { kind: 'commit' }>[] = [];
    const flush = (): void => { if (commits.length) entries.push({ kind: 'commits', key: 'commits-' + commits[0]?.id, commits }); commits = []; };
    for (const item of state.conversation?.timeline ?? []) {
      if (item.kind === 'commit') { commits.push(item); continue; }
      if (item.kind === 'review' && (item.state === 'pending' || (!item.bodyHtml.trim() && item.state === 'commented' && !reviewComments(item).length))) continue;
      flush();
      entries.push(item.kind === 'event' ? { kind: 'event', key: 'event-' + item.id, item } : { kind: 'comment', key: 'comment-' + item.id, item });
    }
    flush();
    if (state.conversation) {
      $('conversation').classList.toggle('folded', prefs.conversationFolded);
      $('fold-conversation').setAttribute('aria-expanded', String(!prefs.conversationFolded));
      $('conversation-count').textContent = entries.length ? String(entries.length) : '';
      $('conversation-tab-count').textContent = $('conversation-count').textContent;
    }
    const hidden = ui.conversationAll ? 0 : Math.max(0, entries.length - recentEntries - 1);
    showConversation($('timeline'), $('conversation-form'), { tick: ++tick, state, entries, hidden, place, redraw });
  }, $('conversation'));
}

/** A review's diff comments, found in the page's GitHub threads and in page order. */
export function reviewComments(review: Extract<TimelineItem, { kind: 'review' }>): { thread: GitHubThreadView; message: GitHubMessageView }[] {
  const ids = new Set(review.comments);
  return (received.current?.github ?? []).flatMap((thread) => thread.messages.filter((entry) => ids.has(entry.id)).map((entry) => ({ thread, message: entry })));
}

const checkMarks: Record<NonNullable<Extract<TimelineItem, { kind: 'commit' }>['checks']>, readonly [StateShape, string, string]> = {
  success: ['done', 'ok', 'Checks passed'], failure: ['failed', 'bad', 'Checks failed'], pending: ['active', 'wait', 'Checks running'],
};

export function commitTitle(commit: Extract<TimelineItem, { kind: 'commit' }>): string {
  return commit.message ? commit.headline + '\n\n' + commit.message : commit.headline;
}

export function checkMark(commit: Extract<TimelineItem, { kind: 'commit' }>): HTMLElement[] {
  if (!commit.checks) return [];
  const [shape, tone, label] = checkMarks[commit.checks];
  return [stateIcon(shape, tone, label)];
}

/** Files, added and removed lines: always three cells, empty when GitHub could not count them. */
export function commitStats(commit: Extract<TimelineItem, { kind: 'commit' }>): HTMLElement[] {
  const lines = commit.additions !== undefined && commit.deletions !== undefined;
  return [
    el('span', 'muted num', commit.files === undefined ? '' : commit.files + (commit.files === 1 ? ' file' : ' files')),
    el('span', 'ok num', lines ? '+' + commit.additions : ''),
    el('span', 'bad num', lines ? '−' + commit.deletions : ''),
  ];
}

export function hiddenComment(entry: { readonly id: string; readonly hidden?: string }): boolean {
  return entry.hidden !== undefined && !revealed.has(entry.id);
}
