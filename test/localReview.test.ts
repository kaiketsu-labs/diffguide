import assert from 'node:assert/strict';
import { githubFeatures } from '../src/core/forge.js';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach } from 'node:test';
import test from 'node:test';
import { promisify } from 'node:util';
import type * as vscode from 'vscode';
import type { AgentChoice } from '../src/core/agent.js';
import { anchorFromText } from '../src/core/anchors.js';
import type { ReviewBridge, ReviewStore } from '../src/core/contracts.js';
import { getHeadRevision } from '../src/core/git/git.js';
import { checkoutLabel, groupByRepository, listLocalCheckouts, type LocalCheckout, matchesFilter, parseWorktreeList, plainFolder } from '../src/core/git/localCheckouts.js';
import { useEditorHighlighter } from '../src/core/codePreview.js';
import { createReviewStore } from '../src/core/store.js';
import { wholeFileDiff } from '../src/core/unifiedDiff.js';
import { LocalFilesView } from '../src/hosts/vscode/localFilesView.js';
import { localClaudeStatus, LocalReview } from '../src/hosts/vscode/localReview.js';
import { LocalSessions } from '../src/hosts/vscode/localSessions.js';
import { isPageOpen, showPullRequestOverview } from '../src/hosts/vscode/reviewPanel.js';
import type { ClaudeLauncher } from '../src/hosts/vscode/setup.js';
import type { ExtensionMessage, OverviewActions, OverviewState } from '../src/page/protocol.js';
import { extensionContext, FakeMemento, resetFakeWindow, Uri, window, workspace } from './fakes/vscode.js';

const executeFile = promisify(execFile);
const cleanup: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose();
  resetFakeWindow();
  workspace.watchers.length = 0;
});

async function git(root: string, args: readonly string[]): Promise<void> {
  await executeFile('git', [
    '-C', root, '-c', 'user.name=DiffGuide Test', '-c', 'user.email=diffguide@example.invalid',
    '-c', 'commit.gpgSign=false', '-c', `core.hooksPath=${path.join(root, 'no-hooks')}`, ...args,
  ], { encoding: 'utf8', timeout: 10_000 });
}

async function until(check: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 400 && !check(); attempt++) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.ok(check(), 'condition not reached');
}

const bridge: ReviewBridge = {
  descriptor: { version: 1, url: 'http://127.0.0.1:1', token: 'token', workspaceRoot: '/repo' },
  state: { connected: true, deliveryReady: true },
  onChange: () => ({ dispose: () => undefined }),
  dispose: () => undefined,
};

/** A launcher that records the page's Claude choices instead of starting Claude. */
function fakeLauncher(): ClaudeLauncher & { readonly choices: AgentChoice[] } {
  const choices: AgentChoice[] = [];
  return {
    choices, hasTerminal: false,
    start: async () => undefined, copyCommand: async () => undefined, connectRunning: async () => undefined,
    onDidChange: () => ({ dispose: () => undefined }),
    conversations: async () => [{ id: '0f5c3c5e-1111-4222-8333-944445555666', title: 'Retry backoff', modifiedAt: 0, branch: 'main', running: true }],
    connect: async (choice) => { choices.push(choice); return choice.how === 'copy' ? 'Command copied.' : undefined; },
    dispose: () => undefined,
  };
}

/** A repository with a changed file, an untracked file, an ignored file and an untouched one, reviewed through `LocalReview`. */
async function fixture(): Promise<{ root: string; data: string; store: ReviewStore; review: LocalReview; launcher: ReturnType<typeof fakeLauncher> }> {
  const scratch = await realpath(await mkdtemp(path.join(tmpdir(), 'diffguide-local-')));
  cleanup.push(() => rm(scratch, { recursive: true, force: true }));
  const root = path.join(scratch, 'repo');
  await mkdir(path.join(root, 'src'), { recursive: true });
  await git(scratch, ['init', '--quiet', '--initial-branch=main', root]);
  await writeFile(path.join(root, '.gitignore'), 'ignored.txt\n');
  await writeFile(path.join(root, 'src', 'changed.ts'), 'export const changed = 1;\n');
  await writeFile(path.join(root, 'src', 'kept.ts'), 'export const kept = 1;\nexport const more = 2;\n');
  await git(root, ['add', '.']);
  await git(root, ['commit', '--quiet', '-m', 'base']);
  await writeFile(path.join(root, 'src', 'changed.ts'), 'export const changed = 2;\n');
  await writeFile(path.join(root, 'new.ts'), 'export const added = 1;\nexport const second = 2;\n');
  await writeFile(path.join(root, 'ignored.txt'), 'secret\n');
  const data = path.join(scratch, 'storage', 'local-review');
  const store = await createReviewStore(path.join(scratch, 'storage', 'review.json'), root);
  const context = { ...extensionContext(new FakeMemento()), extensionUri: Uri.file('/extension') } as unknown as vscode.ExtensionContext;
  const launcher = fakeLauncher();
  const review = new LocalReview(context, root, store, bridge, data, launcher);
  cleanup.push(() => { review.dispose(); });
  return { root, data, store, review, launcher };
}

/** Messages the page received that carry files. */
function fileMessages(): ExtensionMessage[] {
  return (window.panels.at(-1)?.sent ?? []).filter((message): message is ExtensionMessage => typeof message === 'object' && message !== null && 'files' in message);
}

test('shows changed and untracked files, and unchanged files only while they have open threads', async () => {
  const { root, store, review } = await fixture();
  const { files } = await review.readFiles();
  assert.deepEqual(files.map((file) => [file.path, file.change]), [['new.ts', 'added'], ['src/changed.ts', 'modified']]);
  assert.deepEqual(files[0]?.hunks[0]?.lines.map((line) => [line.kind, line.newLine]), [['add', 1], ['add', 2]]);

  const base = await getHeadRevision(root);
  assert.ok(base !== undefined);
  const anchor = anchorFromText('export const kept = 1;\nexport const more = 2;\n', { path: 'src/kept.ts', startLine: 2, endLine: 2, side: 'working', baseRevision: base });
  const thread = await store.submit(anchor, 'Why two exports?', 'ask');
  const withThread = await review.readFiles();
  const kept = withThread.files.find((file) => file.path === 'src/kept.ts');
  assert.equal(kept?.change, 'unchanged');
  assert.deepEqual(kept?.hunks[0]?.lines.map((line) => [line.kind, line.oldLine, line.newLine]), [['context', 1, 1], ['context', 2, 2]]);

  await store.resolve(thread.id, true);
  assert.equal((await review.readFiles()).files.some((file) => file.path === 'src/kept.ts'), false);
});

test('shows changed and untracked files before their colors, and hands the colors over after', async (t) => {
  let calls = 0;
  useEditorHighlighter({ prepare: async () => undefined, styles: () => '', highlight: (code: string) => { calls++; return `<span class="tm-ff0000">${code.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')}</span>`; } });
  t.after(() => { useEditorHighlighter(undefined); });
  const { review } = await fixture();
  const htmlOf = (files: readonly { path: string; hunks: readonly { lines: readonly { html: string }[] }[] }[]) => files.map((file) => [file.path, file.hunks.flatMap((hunk) => hunk.lines.map((line) => line.html.includes('<span')))]);

  const cold = await review.readFiles();
  assert.equal(calls, 0, 'the uncolored files ran the highlighter');
  assert.deepEqual(htmlOf(cold.files), [['new.ts', [false, false]], ['src/changed.ts', [false, false]]]);
  assert.ok(cold.colored !== undefined);
  const batches: string[] = [];
  const colored = await cold.colored((files) => { batches.push(...files.map((file) => file.path)); });
  assert.deepEqual(batches.sort(), ['new.ts', 'src/changed.ts']);
  assert.deepEqual(htmlOf(colored), [['new.ts', [true, true]], ['src/changed.ts', [true, true]]]);

  const warm = await review.readFiles();
  assert.equal(warm.colored, undefined);
  assert.deepEqual(htmlOf(warm.files), htmlOf(colored));
});

test('comments from the page go to the workspace review at HEAD, only on files the page shows', async () => {
  const { root, store, review } = await fixture();
  await review.open();
  const panel = window.panels.at(-1);
  assert.ok(panel !== undefined);
  cleanup.push(() => { panel.dispose(); });
  assert.match(panel.webview.html, /<body class="local"[ >]/u);
  panel.receive({ action: 'ready' });
  await until(() => fileMessages().length > 0);

  panel.receive({ action: 'comment', form: 'composer', path: 'src/changed.ts', side: 'new', startLine: 1, endLine: 1, text: 'Why 2?', intent: 'implement' });
  await until(() => store.threads.length === 1);
  const [thread] = store.threads;
  assert.equal(thread?.anchor.path, 'src/changed.ts');
  assert.equal(thread?.anchor.side, 'working');
  assert.equal(thread?.anchor.baseRevision, await getHeadRevision(root));
  assert.equal(thread?.intent, 'implement');
  assert.equal(thread?.anchor.columns, undefined);
  assert.equal(store.pendingEvents.length, 1);

  panel.receive({ action: 'comment', form: 'composer', path: 'src/changed.ts', side: 'new', startLine: 1, endLine: 1, text: 'Why const?', intent: 'ask', columns: { start: 7, end: 12 } });
  await until(() => store.threads.length === 2);
  assert.deepEqual(store.threads[1]?.anchor.columns, { start: 7, end: 12 });
  // Columns past the line's end still leave the comment on its line.
  panel.receive({ action: 'comment', form: 'composer', path: 'src/changed.ts', side: 'new', startLine: 1, endLine: 1, text: 'And here?', intent: 'ask', columns: { start: 7, end: 99 } });
  await until(() => store.threads.length === 3);
  assert.equal(store.threads[2]?.anchor.columns, undefined);

  panel.receive({ action: 'comment', form: 'composer', path: 'src/kept.ts', side: 'new', startLine: 1, endLine: 1, text: 'And this?', intent: 'ask' });
  await until(() => panel.sent.some((message) => typeof message === 'object' && message !== null && 'error' in message));
  assert.equal(store.threads.length, 3);
});

test('a comment taken back from the page leaves the review and comes back to edit where it was', async () => {
  const { store, review } = await fixture();
  await review.open();
  const panel = window.panels.at(-1);
  assert.ok(panel !== undefined);
  cleanup.push(() => { panel.dispose(); });
  panel.receive({ action: 'ready' });
  await until(() => fileMessages().length > 0);
  panel.receive({ action: 'comment', form: 'composer', path: 'src/changed.ts', side: 'new', startLine: 1, endLine: 1, text: 'Why 2?', intent: 'implement' });
  await until(() => store.threads.length === 1);
  const id = store.threads[0]!.id;
  const shows = (message: unknown): boolean => typeof message === 'object' && message !== null && 'state' in message
    && (message as { state: { threads: readonly { id: string }[] } }).state.threads.some((thread) => thread.id === id);
  await until(() => panel.sent.some(shows));
  panel.receive({ action: 'withdraw', form: 'withdraw:' + id, id });
  await until(() => panel.sent.some((message) => typeof message === 'object' && message !== null && 'restored' in message));
  const sent = panel.sent.find((message) => typeof message === 'object' && message !== null && 'restored' in message) as { restored: unknown; notice: { text: string } };
  assert.deepEqual(sent.restored, { thread: id, text: 'Why 2?', threadRemoved: true, path: 'src/changed.ts', side: 'new', startLine: 1, endLine: 1 });
  assert.equal(sent.notice.text, 'Took the comment back before Claude read it.');
  assert.equal(store.threads.length, 0);
  assert.equal(store.pendingEvents.length, 0);
});

test('the page opens at diffGuide.fontSize and follows a change to it', async () => {
  const { review } = await fixture();
  workspace.configurationValues.set('diffGuide.fontSize', 15);
  cleanup.push(() => { workspace.configurationValues.delete('diffGuide.fontSize'); });
  await review.open();
  const panel = window.panels.at(-1);
  assert.ok(panel !== undefined);
  cleanup.push(() => { panel.dispose(); });
  assert.match(panel.webview.html, /body\{--ui-scale:1\.25\}/u);

  workspace.configurationValues.set('diffGuide.fontSize', 18);
  workspace.changeConfiguration('diffGuide.transport');
  workspace.changeConfiguration('diffGuide.fontSize');
  assert.deepEqual(panel.sent.filter((message) => typeof message === 'object' && message !== null && 'fontSize' in message), [{ fontSize: 18 }]);
});

test('without diffGuide.fontSize the page opens at the editor font size and follows a change to it', async () => {
  const { review } = await fixture();
  workspace.configurationValues.set('editor.fontSize', 15);
  cleanup.push(() => { workspace.configurationValues.delete('editor.fontSize'); });
  await review.open();
  const panel = window.panels.at(-1);
  assert.ok(panel !== undefined);
  cleanup.push(() => { panel.dispose(); });
  assert.match(panel.webview.html, /body\{--ui-scale:1\.25\}/u);

  workspace.configurationValues.set('editor.fontSize', 18);
  workspace.changeConfiguration('editor.fontSize');
  assert.deepEqual(panel.sent.filter((message) => typeof message === 'object' && message !== null && 'fontSize' in message), [{ fontSize: 18 }]);
});

test('opening an unchanged file shows it whole until it is closed', async () => {
  const { review } = await fixture();
  await review.openFile('src/kept.ts');
  const panel = window.panels.at(-1);
  assert.ok(panel !== undefined);
  cleanup.push(() => { panel.dispose(); });
  panel.receive({ action: 'ready' });
  await until(() => fileMessages().length > 0);
  const [message] = fileMessages();
  assert.equal(message?.files?.find((file) => file.path === 'src/kept.ts')?.change, 'unchanged');

  panel.receive({ action: 'close-files', paths: ['src/kept.ts'] });
  await until(() => fileMessages().length > 1);
  assert.equal(fileMessages().at(-1)?.files?.some((file) => file.path === 'src/kept.ts'), false);
});

test('keeps Viewed marks in its own storage, not beside the repository', async () => {
  const { root, data, review } = await fixture();
  await review.open();
  const panel = window.panels.at(-1);
  assert.ok(panel !== undefined);
  cleanup.push(() => { panel.dispose(); });
  panel.receive({ action: 'ready' });
  await until(() => fileMessages().length > 0);
  panel.receive({ action: 'viewed', path: 'src/changed.ts', viewed: true });
  await until(() => panel.sent.some((message) => (message as ExtensionMessage).state?.viewed.includes('src/changed.ts') === true));
  await stat(path.join(data, 'reviewed-files.json'));
  await assert.rejects(stat(`${root}.review`));
});

test('says whether comments reach a Claude session and how many wait', () => {
  assert.equal(localClaudeStatus({ state: { connected: false } }, 0).text, 'Claude not connected');
  assert.equal(localClaudeStatus({ state: { connected: true, deliveryReady: true } }, 2).text, 'Claude connected · 2 waiting');
  assert.equal(localClaudeStatus({ state: { connected: true, deliveryReady: false } }, 0).text, 'Delivery paused');
});

test('lists a single checkout as one row with its changed files and open comments, opening its review page', async () => {
  const { root, store } = await fixture();
  const base = await getHeadRevision(root);
  assert.ok(base !== undefined);
  await store.submit(anchorFromText('export const kept = 1;\n', { path: 'src/kept.ts', startLine: 1, endLine: 1, side: 'working', baseRevision: base }), 'Note', 'ask');
  const checkout: LocalCheckout = { root, name: 'repo', repository: root, branch: 'main', kind: 'folder' };
  const view = new LocalFilesView(async () => [checkout], async () => store.threads);
  cleanup.push(() => { view.dispose(); });
  const top = await view.getChildren();
  assert.deepEqual(top.map((node) => node.kind), ['checkout']);
  const [row] = top;
  assert.ok(row !== undefined);
  const item = await view.getTreeItem(row);
  assert.equal(item.description, '2 changed · 1 comment');
  assert.equal(item.command?.command, 'diffGuide.openLocalReview');
  assert.deepEqual(await view.getChildren(row), []);
});

test('lists a repository and its worktrees as checkouts', async () => {
  const { root } = await fixture();
  await git(root, ['add', '.']);
  await git(root, ['commit', '--quiet', '-m', 'more']);
  const worktree = path.join(path.dirname(root), 'repo-fix');
  await git(root, ['worktree', 'add', '--quiet', '-b', 'fix/anchors', worktree]);
  const checkouts = await listLocalCheckouts([root]);
  assert.deepEqual(checkouts.map(({ root: folder, branch, kind, repository }) => [folder, branch, kind, repository]), [[root, 'main', 'folder', root], [worktree, 'fix/anchors', 'worktree', root]]);
  assert.equal(checkoutLabel(checkouts[1]!), 'fix/anchors');

  const view = new LocalFilesView(async () => checkouts, async () => []);
  cleanup.push(() => { view.dispose(); });
  const [group] = await view.getChildren();
  assert.ok(group?.kind === 'repository');
  assert.equal((await view.getTreeItem(group)).description, '2');
  const rows = await view.getChildren(group);
  assert.deepEqual(rows.map((node) => node.kind === 'checkout' ? node.checkout.branch : node.kind), ['main', 'fix/anchors']);
  const [, fix] = rows;
  assert.ok(fix !== undefined);
  assert.equal((await view.getTreeItem(fix)).description, 'worktree');
});

test('reads Git\'s worktree list without bare or prunable entries', () => {
  assert.deepEqual(parseWorktreeList('worktree /a\nHEAD 1234567890\nbranch refs/heads/main\n\nworktree /b\nHEAD abcdef1234\ndetached\n\nworktree /c\nHEAD 1\nprunable gitdir file points to non-existent location\n\nworktree /d\nbare\n'),
    [{ path: '/a', branch: 'main' }, { path: '/b', branch: 'abcdef1' }]);
});

test('shows a whole file as one hunk, and binary or empty files without lines', () => {
  assert.equal(wholeFileDiff('a.bin', Buffer.from([1, 0, 2]), 'added').binary, true);
  assert.deepEqual(wholeFileDiff('empty.ts', Buffer.from(''), 'unchanged').hunks, []);
  const added = wholeFileDiff('a.ts', Buffer.from('one\ntwo\n'), 'added');
  assert.equal(added.additions, 2);
  assert.equal(added.hunks[0]?.header, '@@ -0,0 +1,2 @@');
});

test('connects Claude from the page menu and lists conversations to resume', async () => {
  const { review, launcher } = await fixture();
  await review.open();
  const panel = window.panels.at(-1);
  assert.ok(panel !== undefined);
  cleanup.push(() => { panel.dispose(); });
  const sent = (key: string): unknown[] => panel.sent.filter((message) => typeof message === 'object' && message !== null && key in message);

  panel.receive({ action: 'claude-conversations' });
  await until(() => sent('conversations').length > 0);
  assert.deepEqual((sent('conversations')[0] as ExtensionMessage).conversations?.map((conversation) => conversation.title), ['Retry backoff']);

  panel.receive({ action: 'connect-claude', how: 'resume', session: '0f5c3c5e-1111-4222-8333-944445555666' });
  panel.receive({ action: 'connect-claude', how: 'resume', session: '--dangerously-skip-permissions' });
  panel.receive({ action: 'connect-claude', how: 'copy' });
  panel.receive({ action: 'connect-claude', how: 'running' });
  await until(() => sent('runningReady').length > 0);
  assert.deepEqual(launcher.choices, [{ how: 'resume', session: '0f5c3c5e-1111-4222-8333-944445555666' }, { how: 'copy' }, { how: 'running' }]);
  assert.deepEqual((sent('notice')[0] as ExtensionMessage).notice, { text: 'Command copied.' });
});

test('gives each checkout its own comments, Claude connection and page', async () => {
  const { root } = await fixture();
  await git(root, ['add', '.']);
  await git(root, ['commit', '--quiet', '-m', 'more']);
  const worktree = path.join(path.dirname(root), 'repo-fix');
  await git(root, ['worktree', 'add', '--quiet', '-b', 'fix/anchors', worktree]);
  const storage = path.join(path.dirname(root), 'window-storage');
  const context = { ...extensionContext(new FakeMemento()), extensionUri: Uri.file('/extension'), extensionPath: '/extension' } as unknown as vscode.ExtensionContext;
  const sessions = new LocalSessions(context, storage, undefined);
  cleanup.push(() => { sessions.dispose(); });
  const [first, second] = await Promise.all([sessions.get(root), sessions.get(worktree)]);
  assert.equal(await sessions.get(root), first);
  assert.notEqual(first.store, second.store);
  assert.equal(first.bridge.descriptor.workspaceRoot, root);
  assert.equal(second.bridge.descriptor.workspaceRoot, worktree);
  assert.notEqual(first.bridge.descriptor.url, second.bridge.descriptor.url);

  const before = window.panels.length;
  await first.review.open();
  await second.review.open();
  await first.review.open();
  assert.equal(window.panels.length, before + 2);
  for (const panel of window.panels.slice(-2)) cleanup.push(() => { panel.dispose(); });

  const restored = new LocalSessions(context, storage, undefined);
  cleanup.push(() => { restored.dispose(); });
  await restored.restore(async () => true);
  assert.equal((await restored.find(worktree))?.store.workspaceRoot, worktree);
});

test('offers the branch\'s open PR and hands the tab to its review page', async () => {
  const { review } = await fixture();
  const opened: number[] = [];
  const pullRequest = { number: 31, title: 'Retry backoff', url: 'https://github.com/o/r/pull/31', author: 'me', draft: false, headBranch: 'main', baseBranch: 'develop' };
  review.usePullRequests({ find: async (branch) => branch === 'main' ? pullRequest : undefined, open: async (found) => { opened.push(found.number); } });
  await review.open();
  const panel = window.panels.at(-1);
  assert.ok(panel !== undefined);
  cleanup.push(() => { panel.dispose(); });
  await until(() => panel.sent.some((message) => (message as ExtensionMessage).state?.branchPullRequest?.number === 31));

  panel.receive({ action: 'open-pr' });
  await until(() => opened.length === 1);
  assert.deepEqual(opened, [31]);

  const before = window.panels.length;
  await showPullRequestOverview('o/r#31', async () => ({ title: '#31 Retry backoff', author: 'me', headBranch: 'main', baseBranch: 'develop', url: pullRequest.url,
    features: githubFeatures, viewed: [], read: [], claude: { text: '', running: false, retry: false }, analysis: { running: false, stale: false }, threads: [] }),
  () => ({ dispose: () => undefined }), { readFiles: async () => ({ files: [], selection: { range: { kind: 'all' }, whitespace: false }, atHead: true }), pollGitHub: async () => ({ reload: false, files: false }) } as unknown as OverviewActions,
  Uri.file('/extension') as unknown as vscode.Uri, undefined, undefined, review.key);
  assert.equal(window.panels.length, before);
  assert.equal(panel.disposed, false);
  assert.doesNotMatch(panel.webview.html, /<body class="local"[ >]/u);
  assert.equal(isPageOpen(review.key), false);
  assert.equal(isPageOpen('o/r#31'), true);
});

test('groups checkouts by repository and filters them by repository, branch or PR', () => {
  const pr = (number: number, title: string) => ({ version: 1 as const, repository: 'o/a', role: 'author' as const,
    pullRequest: { number, title, url: '', author: 'me', draft: false, headBranch: 'x', baseBranch: 'main' } });
  const checkouts: LocalCheckout[] = [
    { root: '/b', name: 'beta', repository: '/b', branch: 'main', kind: 'folder' },
    { root: '/a/pr-26', name: 'alpha', repository: '/a', branch: 'abc1234', kind: 'pr', pullRequest: pr(26, 'Review page') },
    { root: '/a-fix', name: 'alpha', repository: '/a', branch: 'fix/anchors', kind: 'worktree' },
    { root: '/a', name: 'alpha', repository: '/a', branch: 'main', kind: 'folder' },
    { root: '/a/pr-19', name: 'alpha', repository: '/a', branch: 'def5678', kind: 'pr', pullRequest: pr(19, 'Sandbox') },
  ];
  assert.deepEqual(groupByRepository(checkouts).map(({ name, checkouts: members }) => [name, members.map(checkoutLabel)]),
    [['alpha', ['main', 'fix/anchors', '#19 Sandbox', '#26 Review page']], ['beta', ['main']]]);
  assert.deepEqual(checkouts.filter((checkout) => matchesFilter(checkout, 'ANCH')).map((checkout) => checkout.root), ['/a-fix']);
  assert.deepEqual(checkouts.filter((checkout) => matchesFilter(checkout, '#19')).map((checkout) => checkout.root), ['/a/pr-19']);
  assert.equal(checkouts.filter((checkout) => matchesFilter(checkout, 'beta')).length, 1);
});

test('a folder outside Git shows its files whole, without a diff or Claude\'s code review', async () => {
  const scratch = await realpath(await mkdtemp(path.join(tmpdir(), 'diffguide-plain-')));
  cleanup.push(() => rm(scratch, { recursive: true, force: true }));
  const root = path.join(scratch, 'notes');
  await mkdir(path.join(root, 'node_modules', 'dep'), { recursive: true });
  await writeFile(path.join(root, 'plan.md'), '# Plan\n');
  await writeFile(path.join(root, 'node_modules', 'dep', 'index.js'), 'module.exports = 1;\n');
  const store = await createReviewStore(path.join(scratch, 'storage', 'review.json'), root);
  const context = { ...extensionContext(new FakeMemento()), extensionUri: Uri.file('/extension') } as unknown as vscode.ExtensionContext;
  const review = new LocalReview(context, root, store, bridge, path.join(scratch, 'storage', 'local-review'), fakeLauncher());
  cleanup.push(() => { review.dispose(); });

  const { files, repositoryFiles } = await review.readFiles();
  assert.deepEqual(files.map((file) => [file.path, file.change]), [['plan.md', 'unchanged']]);
  assert.deepEqual(repositoryFiles, ['plan.md']);
  await review.open();
  await until(() => window.panels.length > 0);
  const state = await until(() => (window.panels.at(-1)?.sent ?? []).some((message) => typeof message === 'object' && message !== null && 'state' in message))
    .then(() => (window.panels.at(-1)?.sent ?? []).find((message): message is { state: OverviewState } => typeof message === 'object' && message !== null && 'state' in message)?.state);
  assert.equal(state?.headBranch, '');
  assert.equal(state?.review, undefined);
});

test('names a folder outside Git after the folder, with no branch', () => {
  const folder = plainFolder('/work/notes');
  assert.equal(checkoutLabel(folder), 'notes');
  assert.equal(folder.plain, true);
});
