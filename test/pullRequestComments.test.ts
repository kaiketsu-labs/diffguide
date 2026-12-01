import assert from 'node:assert/strict';
import { githubFeatures } from '../src/core/forge.js';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import { diffRanges, draftReplyTask, placeComment, githubFeedbackRequest, githubReplyTask, readClaudeCommits, readGitHubLinks, writeClaudeCommits, writeGitHubLinks } from '../src/core/pullRequestComments.js';
import type { PullRequestSession } from '../src/hosts/vscode/pullRequestSessions.js';
import { overviewHtml } from '../src/page/html.js';
import { buildOverviewState } from '../src/page/overviewState.js';

test('reads the lines each side of a diff shows, so comments outside it go on the whole file', () => {
  const diff = '@@ -1,3 +1,4 @@\n a\n+b\n@@ -20 +21,0 @@\n-c\n@@ -40,2 +41,6 @@\n';
  assert.deepEqual(diffRanges(diff, 'RIGHT'), [{ start: 1, end: 4 }, { start: 41, end: 46 }]);
  assert.deepEqual(diffRanges(diff, 'LEFT'), [{ start: 1, end: 3 }, { start: 20, end: 20 }, { start: 40, end: 41 }]);
});

test('summarizes a PR for its overview and keeps model text out of the page markup', () => {
  const thread = {
    id: 't1', intent: 'ask', status: 'answered', resolved: false, outdated: false, latestEventId: 'e1',
    anchor: { path: 'src/a.ts', startLine: 12, endLine: 14, side: 'working', selectedText: 'retry();' }, messages: [{ id: 'm1', author: 'human', text: 'Why\n</script><b>?', createdAt: '' }],
  };
  const opened = {
    session: {
      store: { threads: [thread], events: [] },
      activity: () => undefined,
      publication: () => ({ url: 'https://github.com/acme/app/pull/3#r1', pending: true }),
    },
    runner: { activity: { running: true, step: 'Reading src/a.ts', threads: new Set(), skipped: 0 } },
    commits: () => [],
  } as unknown as PullRequestSession;
  const state = buildOverviewState({
    number: 3, title: 'Mock data', url: 'https://github.com/acme/app/pull/3', author: 'alice', draft: false, headBranch: 'feature', baseBranch: 'main',
  }, opened, ['src/a.ts'], [], 3, undefined, [{
    id: 'PRRT_1', path: 'src/b.ts', side: 'LEFT', startLine: 4, endLine: 5, outdated: true, resolved: false, url: 'https://github.com/acme/app/pull/3#discussion_r9',
    pending: true, comments: [{ id: 'C1', author: 'bob', avatarUrl: 'https://avatars.githubusercontent.com/bob', pending: true, bodyHtml: '<p>Rename &amp; </p><script>x</script><u>', canDelete: true, createdAt: '2026-01-01T00:00:00Z',
      body: 'Rename\n```suggestion\nconst renamed = 1;\n```', canEdit: true, canHide: false, canReact: true, edited: false, reactions: [{ content: 'HEART', count: 2, viewerReacted: true }] }],
  }]);
  assert.deepEqual(state.github, [{ id: 'PRRT_1', location: 'src/b.ts:4', text: 'Rename & x', status: 'Pending · Outdated', url: 'https://github.com/acme/app/pull/3#discussion_r9',
    path: 'src/b.ts', side: 'old', startLine: 4, endLine: 5, outdated: true, resolved: false, pending: true, messages: [{ id: 'C1', author: 'bob', avatarUrl: 'https://avatars.githubusercontent.com/bob', pending: true, html: '<p>Rename &amp; </p><script>x</script><u>', canDelete: true, createdAt: '2026-01-01T00:00:00Z',
      body: 'Rename\n```suggestion\nconst renamed = 1;\n```', canEdit: true, canHide: false, canReact: true, edited: false, reactions: [{ content: 'HEART', count: 2, viewerReacted: true }], suggestion: true }] }]);
  assert.deepEqual([state.author, state.headBranch, state.baseBranch], ['alice', 'feature', 'main']);
  assert.deepEqual(state.claude, { text: 'Claude · Reading src/a.ts', running: true, retry: false });
  assert.deepEqual(state.threads, [{ id: 't1', location: 'src/a.ts:12', text: 'Why </script><b>?', status: 'Answered · On GitHub (pending)', url: 'https://github.com/acme/app/pull/3#r1',
    path: 'src/a.ts', side: 'new', startLine: 12, endLine: 14, resolved: false, messages: [{ author: 'human', html: '<p>Why<br>&lt;/script&gt;&lt;b&gt;?</p>', createdAt: '' }],
  }]);
  const html = overviewHtml({ ...state, features: githubFeatures }, 'overview.js', 'https://example.test/</script><i>.svg');
  assert.ok(!html.includes('</script><b>') && !html.includes('</script><i>') );
});

test('renders local messages as Markdown with highlighted code, and marks whole-file and archived threads', () => {
  const thread = {
    id: 't1', intent: 'ask', status: 'answered', resolved: false, outdated: false, latestEventId: 'e1', archived: true,
    anchor: { path: 'src/a.ts', startLine: 1, endLine: 1, side: 'working', selectedText: '', scope: 'file' },
    messages: [{ id: 'm1', author: 'human', text: '**Why asdf :** split it?', createdAt: '' },
      { id: 'm2', author: 'claude', text: 'Yes:\n\n```ts\nconst a = 1;\n```\n\n```suggestion\nnot a suggestion here\n```', createdAt: '' }],
  };
  const opened = {
    session: { store: { threads: [thread], events: [] }, activity: () => undefined, publication: () => undefined },
    runner: { activity: { running: false, threads: new Set(), skipped: 0 } },
    commits: () => [],
  } as unknown as PullRequestSession;
  const [view] = buildOverviewState({ number: 3, title: 'T', url: 'https://github.com/acme/app/pull/3', author: 'alice', draft: false, headBranch: 'f', baseBranch: 'main' }, opened, [], [], 1).threads;
  assert.equal(view?.scope, 'file');
  assert.equal(view?.archived, true);
  assert.equal(view?.location, 'src/a.ts');
  assert.equal(view?.status, 'Answered · Archived');
  assert.equal(view?.messages[0]?.html, '<p><strong>Why asdf :</strong> split it?</p>');
  assert.match(view?.messages[1]?.html ?? '', /<span class="hljs-keyword">const<\/span>/u);
  assert.equal(view?.messages[1]?.suggestions, undefined);
});

test('a thread Claude was answering when the user stopped it reads Stopped, not working', () => {
  const thread = {
    id: 't1', intent: 'implement', status: 'working', resolved: false, outdated: false, latestEventId: 'e1',
    anchor: { path: 'src/a.ts', startLine: 1, endLine: 1, side: 'working', selectedText: 'x' },
    messages: [{ id: 'm1', author: 'human', text: 'Fix it', createdAt: '2026-11-06T10:00:00.000Z' }],
  };
  const opened = {
    session: { store: { threads: [thread], events: [] }, activity: () => 'Stopped', publication: () => undefined },
    runner: { activity: { running: false, threads: new Set(['t1']), skipped: 0, stopped: true, error: undefined } },
    commits: () => [],
  } as unknown as PullRequestSession;
  const [view] = buildOverviewState({ number: 3, title: 'T', url: 'https://github.com/acme/app/pull/3', author: 'alice', draft: false, headBranch: 'f', baseBranch: 'main' }, opened, [], [], 1).threads;
  assert.equal(view?.working, undefined);
  assert.equal(view?.status, 'Stopped');
});

test('marks each human message with the intent it was sent with, and leaves Claude\'s and unmatched ones unmarked', () => {
  const thread = {
    id: 't1', intent: 'implement', status: 'answered', resolved: false, outdated: false, latestEventId: 'e2',
    anchor: { path: 'src/a.ts', startLine: 1, endLine: 1, side: 'working', selectedText: 'x' },
    messages: [{ id: 'm1', eventId: 'e1', author: 'human', text: 'Why?', createdAt: '' }, { id: 'm2', eventId: 'e1', author: 'claude', text: 'Because.', createdAt: '' },
      { id: 'm3', eventId: 'e2', author: 'human', text: 'Fix it', createdAt: '' }, { id: 'm4', author: 'human', text: 'Old', createdAt: '' }],
  };
  const opened = {
    session: { store: { threads: [thread], events: [{ id: 'e1', intent: 'ask' }, { id: 'e2', intent: 'implement' }] }, activity: () => undefined, publication: () => undefined },
    runner: { activity: { running: false, threads: new Set(), skipped: 0 } },
    commits: () => [],
  } as unknown as PullRequestSession;
  const [view] = buildOverviewState({ number: 3, title: 'T', url: 'https://github.com/acme/app/pull/3', author: 'alice', draft: false, headBranch: 'f', baseBranch: 'main' }, opened, [], [], 1).threads;
  assert.deepEqual(view?.messages.map((message) => message.intent), ['ask', undefined, 'implement', undefined]);
});

test('quotes a GitHub thread for Claude after the user\'s note, or a default for the intent', () => {
  const comments = [{ author: 'bob', body: 'Rename x\n\nto userId.' }, { author: 'alice', body: 'Agreed ' }];
  assert.equal(githubFeedbackRequest(' Also the tests ', 'implement', comments),
    'Also the tests\n\nGitHub thread:\n\n> **@bob:**\n> Rename x\n>\n> to userId.\n>\n> **@alice:**\n> Agreed');
  assert.match(githubFeedbackRequest('', 'implement', comments), /^Address this feedback from GitHub\./u);
  assert.match(githubFeedbackRequest('  ', 'ask', comments), /^What do you think of this feedback from GitHub\?/u);
});

test('keeps links from local threads to GitHub threads across restarts and drops malformed ones', async () => {
  const dataPath = await mkdtemp(join(tmpdir(), 'links-'));
  assert.equal((await readGitHubLinks(dataPath)).size, 0);
  await writeGitHubLinks(dataPath, new Map([['local-1', { id: 'PRRT_1', url: 'https://github.com/acme/app/pull/7#discussion_r1' }], ['bad', { id: 'x', url: 'http://evil' }]]));
  assert.deepEqual([...await readGitHubLinks(dataPath)], [['local-1', { id: 'PRRT_1', url: 'https://github.com/acme/app/pull/7#discussion_r1' }]]);
});

test('keeps the commits Claude made per local thread across restarts and drops malformed ones', async () => {
  const dataPath = await mkdtemp(join(tmpdir(), 'commits-'));
  assert.equal((await readClaudeCommits(dataPath)).size, 0);
  const oid = 'a'.repeat(40);
  await writeClaudeCommits(dataPath, new Map([['local-1', [{ oid, subject: 'Use the limit', eventId: 'event-2' }, { oid: '--force', subject: 'x' }]], ['bad', [{ oid: 'zz', subject: 'y' }]]]));
  assert.deepEqual([...await readClaudeCommits(dataPath)], [['local-1', [{ oid, subject: 'Use the limit', eventId: 'event-2' }]]]);
});

test('ends a thread\'s live log once Claude\'s reply from the current run arrives, while the run still wraps up', () => {
  const startedAt = Date.parse('2026-11-05T10:00:00Z');
  const stateWith = (replyAt: string) => {
    const thread = {
      id: 't1', intent: 'ask', status: 'answered', resolved: false, outdated: false, latestEventId: 'e1',
      anchor: { path: 'src/a.ts', startLine: 1, endLine: 1, side: 'working', selectedText: 'x' },
      messages: [{ id: 'm1', author: 'human', text: 'hello?', createdAt: '2026-11-05T09:59:00Z' }, { id: 'm2', author: 'claude', text: 'Hi.', createdAt: replyAt }],
    };
    const opened = {
      session: { store: { threads: [thread], events: [] }, activity: () => 'Claude · Thinking', publication: () => undefined },
      runner: { activity: { running: true, step: 'Thinking', threads: new Set(['t1']), skipped: 0, progress: { steps: [], startedAt } } },
      commits: () => [],
    } as unknown as PullRequestSession;
    return buildOverviewState({ number: 3, title: 'T', url: 'https://github.com/acme/app/pull/3', author: 'alice', draft: false, headBranch: 'f', baseBranch: 'main' }, opened, [], [], 1).threads[0];
  };
  const replied = stateWith('2026-11-05T10:00:05Z');
  assert.equal(replied?.working, undefined);
  assert.equal(replied?.progress, undefined);
  assert.equal(replied?.status, 'Answered');
  const earlier = stateWith('2026-11-05T09:59:30Z');
  assert.equal(earlier?.working, 'Thinking');
  assert.ok(earlier?.progress !== undefined);
});

test('places each commit under Claude\'s reply to the comment it was made for, and older commits at the end', () => {
  const thread = {
    id: 't1', intent: 'implement', status: 'answered', resolved: false, outdated: false, latestEventId: 'e2',
    anchor: { path: 'src/a.ts', startLine: 1, endLine: 1, side: 'working', selectedText: 'x' },
    messages: [
      { id: 'm1', eventId: 'e1', author: 'human', text: 'Use the limit.', createdAt: '2026-11-05T09:00:00Z' },
      { id: 'm2', eventId: 'e1', author: 'claude', text: 'Done.', createdAt: '2026-11-05T09:01:00Z' },
      { id: 'm3', eventId: 'e2', author: 'human', text: 'Why?', createdAt: '2026-11-05T09:02:00Z' },
      { id: 'm4', eventId: 'e2', author: 'claude', text: 'Because.', createdAt: '2026-11-05T09:03:00Z' },
    ],
  };
  const opened = {
    session: { store: { threads: [thread], events: [] }, activity: () => undefined, publication: () => undefined },
    runner: { activity: { running: false, threads: new Set(), skipped: 0 } },
    commits: () => [{ oid: 'a'.repeat(40), subject: 'Use the limit', eventId: 'e1' }, { oid: 'b'.repeat(40), subject: 'Old' }],
  } as unknown as PullRequestSession;
  const view = buildOverviewState({ number: 3, title: 'T', url: 'https://github.com/acme/app/pull/3', author: 'alice', draft: false, headBranch: 'f', baseBranch: 'main' }, opened, [], [], 1).threads[0];
  assert.deepEqual(view?.commits, [{ oid: 'a'.repeat(40), subject: 'Use the limit', after: 1 }, { oid: 'b'.repeat(40), subject: 'Old' }]);
});

test('has Claude draft one GitHub comment for the other reviewers from the thread, with no file edits or tools', () => {
  const thread = {
    id: 't1', intent: 'ask', status: 'answered', resolved: false, outdated: false, latestEventId: 'e2',
    anchor: { path: 'src/client.ts', startLine: 8, endLine: 9, side: 'working', selectedText: 'retry(err)', contextBefore: '', contextAfter: '', documentHash: 'a'.repeat(64), baseRevision: 'b'.repeat(40) },
    messages: [
      { id: 'm1', author: 'human', text: 'Does the client back off on 429?', createdAt: '2026-11-05T09:00:00Z' },
      { id: 'm2', author: 'claude', text: 'No. request() throws on any 4xx.', createdAt: '2026-11-05T09:01:00Z' },
    ],
  } as const;
  const task = draftReplyTask(thread as never, [{ author: 'alice', body: 'Should this retry on 429 too?' }]);
  assert.deepEqual(task.allowedTools, []);
  assert.match(task.prompt, /Do not edit files/u);
  assert.match(task.prompt, /other reviewers/u);
  assert.match(task.prompt, /"location": "src\/client\.ts lines 8-9"/u);
  assert.match(task.prompt, /Should this retry on 429 too\?/u);
  assert.match(task.prompt, /request\(\) throws on any 4xx/u);
  assert.doesNotMatch(draftReplyTask(thread as never, []).prompt, /githubThread/u);
  assert.doesNotMatch(task.prompt, /BEGIN NOTES/u);
  assert.match(draftReplyTask(thread as never, [], '  say it backs off now\n').prompt, /BEGIN NOTES\nsay it backs off now\nEND NOTES/u);
});

test('has Claude draft the human\'s next GitHub reply from the thread, its code and the human\'s notes', () => {
  const task = githubReplyTask({ location: 'src/retry.ts lines 15-15', code: 'if (!isRetryable(error)) throw error;', you: 'fstermann',
    comments: [{ author: 'alice', body: 'Can we find a better name for this?' }] }, 'suggest shouldRetry, keep it short');
  assert.deepEqual(task.allowedTools, []);
  assert.match(task.prompt, /Do not edit files/u);
  assert.match(task.prompt, /\(@fstermann\)/u);
  assert.match(task.prompt, /BEGIN NOTES\nsuggest shouldRetry, keep it short\nEND NOTES/u);
  assert.match(task.prompt, /"code": "if \(!isRetryable\(error\)\) throw error;"/u);
  assert.match(task.prompt, /Can we find a better name for this\?/u);
  const bare = githubReplyTask({ location: 'the file src/retry.ts', comments: [] }).prompt;
  assert.doesNotMatch(bare, /BEGIN NOTES|"code"|\(@/u);
});

test('puts a comment on GitHub\'s head commit when local commits GitHub lacks leave the file as is, and refuses when they change it', async (t) => {
  const repo = await mkdtemp(join(tmpdir(), 'diffguide-place-'));
  t.after(() => rm(repo, { recursive: true, force: true }));
  const git = (...args: string[]): string => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8' }).trim();
  git('init', '--quiet');
  await writeFile(join(repo, 'a.ts'), 'one\n');
  await writeFile(join(repo, 'b.ts'), 'one\n');
  git('add', '.');
  git('commit', '--quiet', '-m', 'base');
  const base = git('rev-parse', 'HEAD');
  await writeFile(join(repo, 'a.ts'), 'one\ntwo\n');
  git('commit', '--quiet', '-am', 'pushed');
  const pushed = git('rev-parse', 'HEAD');
  await writeFile(join(repo, 'b.ts'), 'one\nlocal\n');
  git('commit', '--quiet', '-am', 'not pushed');
  const anchor = (path: string) => ({ path, startLine: 2, endLine: 2, selectedText: 'two', contextBefore: '', contextAfter: '', documentHash: 'x', side: 'working' as const, baseRevision: base });

  const placed = await placeComment(repo, base, anchor('a.ts'), pushed);
  assert.equal(placed.commitId, pushed);
  assert.deepEqual(placed.lines, { start: 2, end: 2 });
  await assert.rejects(placeComment(repo, base, anchor('b.ts'), pushed), /commits GitHub does not have yet/u);
  assert.equal((await placeComment(repo, base, anchor('a.ts'))).commitId, git('rev-parse', 'HEAD'));
});
