import assert from 'node:assert/strict';
import test from 'node:test';
import { agentFeed } from '../src/page/agentFeed.js';
import type { OverviewState } from '../src/page/protocol.js';

type ThreadView = OverviewState['threads'][number];

const thread = (id: string, fields: Partial<ThreadView>, ...times: string[]): ThreadView => ({
  id, location: '', text: '', status: '', path: '', side: 'new', startLine: 1, endLine: 1, resolved: false, ...fields,
  messages: times.map((createdAt, index) => ({ author: index % 2 ? 'claude' : 'human', html: `${id} ${index}`, createdAt })),
});

test('the feed holds every thread\'s messages in time order, each naming where its thread came from', () => {
  const feed = agentFeed([
    thread('line', { location: 'src/stream.ts:16', path: 'src/stream.ts', startLine: 16, resolved: true }, '2026-12-01T10:00:00Z', '2026-12-01T10:03:00Z'),
    thread('file', { location: 'README.md', path: 'README.md', scope: 'file', archived: true }, '2026-12-01T10:01:00Z'),
    thread('pr', { location: 'Conversation', scope: 'pullRequest' }, '2026-12-01T10:02:00Z', '2026-12-01T10:04:00Z'),
    thread('quoted', { location: 'Conversation', scope: 'pullRequest', linkedTo: 'IC1' }, '2026-12-01T10:05:00Z'),
    thread('note', { location: 'src/a.ts:3', path: 'src/a.ts', startLine: 3, origin: 'analysis' }, '2026-12-01T09:00:00Z'),
  ]);
  assert.deepEqual(feed.map(({ html, thread: id, from }) => [html, id, from]), [
    ['note 0', 'note', 'src/a.ts:3'],
    ['line 0', 'line', 'src/stream.ts:16'],
    ['file 0', 'file', 'README.md'],
    ['pr 0', 'pr', undefined],
    ['line 1', 'line', 'src/stream.ts:16'],
    ['pr 1', 'pr', undefined],
    ['quoted 0', 'quoted', 'Conversation'],
  ]);
});
