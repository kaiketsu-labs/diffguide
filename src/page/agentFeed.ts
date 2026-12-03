import type { OverviewState } from './protocol.js';

type ThreadView = OverviewState['threads'][number];

/** One message in the agent panel's feed. `from` is its thread's location; questions about the whole PR leave it out. */
export interface FeedMessage extends Readonly<ThreadView['messages'][number]> {
  readonly thread: string;
  readonly from?: string;
}

/** Every local thread's messages as one timeline, oldest first; messages written at the same time keep their thread order. */
export function agentFeed(threads: readonly ThreadView[]): readonly FeedMessage[] {
  return threads.flatMap((thread) => {
    const wholePullRequest = thread.scope === 'pullRequest' && thread.linkedTo === undefined;
    return thread.messages.map((message) => ({ ...message, thread: thread.id, ...(wholePullRequest ? {} : { from: thread.location }) }));
  }).sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
}
