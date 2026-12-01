import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import type { AgentTask, AgentTaskResult } from '../src/core/agent.js';
import type { ChangeRequestSummary, Forge } from '../src/core/forge.js';
import { cleanUpWorktrees } from '../src/core/git/worktreeCleanup.js';
import type { PageParts } from '../src/page/pullRequest/context.js';
import { DiffView } from '../src/page/pullRequest/diffView.js';
import { worktreeActions } from '../src/page/pullRequest/worktreeActions.js';
import { createReviewData, ensureWorktree, followBase, git as runGit, hasWorktree, migrateWorktrees, readPullRequestBase, readWorktree, recordWorktreeBase, removeWorktree, repositoryStorage, reviewDataPath, worktreePath } from '../src/core/git/worktrees.js';
import { mockPullRequestProvider } from '../src/forges/mockPullRequests.js';
import { openPullRequestFile, parsePullRequestFileUri, pullRequestFileUri, registerPullRequestDiffs } from '../src/hosts/vscode/pullRequestDiff.js';
import { commands, Uri, workspace } from './fakes/vscode.js';

const executeFile = promisify(execFile);

/** Run a fixture Git command without user configuration or hooks. */
async function git(root: string, args: readonly string[]): Promise<void> {
  await executeFile('git', [
    '-C', root, '-c', 'user.name=DiffGuide Test', '-c', 'user.email=diffguide@example.invalid',
    '-c', 'commit.gpgSign=false', '-c', `core.hooksPath=${path.join(root, 'no-hooks')}`, ...args,
  ], { encoding: 'utf8', timeout: 10_000 });
}

const pullRequest: ChangeRequestSummary = {
  number: 5, title: 'Add feature', url: 'https://github.com/acme/app/pull/5',
  author: 'octo', draft: false, headBranch: 'feature', baseBranch: 'main',
};

/** Source clone whose origin has `main` plus a `feature` branch that diverged from it. */
async function fixture(t: { after(callback: () => Promise<void>): void }): Promise<{ source: string; storage: string }> {
  const scratch = await mkdtemp(path.join(tmpdir(), 'diffguide-worktree-'));
  t.after(async () => { await rm(scratch, { recursive: true, force: true }); });
  const origin = path.join(scratch, 'origin');
  const source = path.join(scratch, 'source');
  await git(scratch, ['init', '--quiet', '--initial-branch=main', origin]);
  await writeFile(path.join(origin, 'base.ts'), 'export const base = 1;\n');
  await git(origin, ['add', '.']);
  await git(origin, ['commit', '--quiet', '-m', 'base']);
  await git(origin, ['switch', '--quiet', '-c', 'feature']);
  await writeFile(path.join(origin, 'feature.ts'), 'export const feature = 1;\n');
  await git(origin, ['add', '.']);
  await git(origin, ['commit', '--quiet', '-m', 'feature']);
  await git(origin, ['switch', '--quiet', 'main']);
  await writeFile(path.join(origin, 'later.ts'), 'export const later = 1;\n');
  await git(origin, ['add', '.']);
  await git(origin, ['commit', '--quiet', '-m', 'later on main']);
  await git(scratch, ['clone', '--quiet', origin, source]);
  return { source, storage: path.join(scratch, 'storage') };
}

const detached = async (_number: number, worktree: string): Promise<void> => { await git(worktree, ['switch', '--quiet', '--detach', 'origin/feature']); };

/** Check out the PR branch the way a code host CLI would. */
const provider = (checkouts: string[]): Forge => ({
  ...mockPullRequestProvider,
  readRepository: async () => ({ name: 'acme/app', url: 'https://github.com/acme/app' }),
  listMine: async () => [],
  listReviewRequested: async () => [],
  listFiles: async () => [],
  viewedFiles: async () => new Set(),
  setViewed: async () => undefined,
  publishComment: async () => { throw new Error('not used'); },
  details: async () => { throw new Error('not used'); },
  threads: async () => [],
  overview: async () => { throw new Error('not used'); },
  replyToThread: async () => { throw new Error('not used'); },
  resolveThread: async () => { throw new Error('not used'); },
  deleteComment: async () => { throw new Error('not used'); },
  submitReview: async () => { throw new Error('not used'); },
  merge: async () => { throw new Error('not used'); },
  editPullRequest: async () => { throw new Error('not used'); },
  setDraft: async () => { throw new Error('not used'); },
  requestReviewers: async () => { throw new Error('not used'); },
  removeReviewers: async () => { throw new Error('not used'); },
  deleteBranch: async () => { throw new Error('not used'); },
  pickerOptions: async () => { throw new Error('not used'); },
  checkout: async (number, worktree) => {
    checkouts.push(`${number}@${worktree}`);
    await git(worktree, ['switch', '--quiet', '-c', 'feature', 'origin/feature']);
  },
});

test('creates a PR worktree once, reviews it against the merge base and removes it', async (t) => {
  const { source, storage } = await fixture(t);
  const checkouts: string[] = [];

  const folder = await ensureWorktree(source, storage, provider(checkouts), 'acme/app', pullRequest, 'reviewer');
  assert.equal(folder, worktreePath(storage, 'acme/app', 5));
  assert.equal(await ensureWorktree(source, storage, provider(checkouts), 'acme/app', pullRequest, 'reviewer'), folder);
  assert.equal(checkouts.length, 1);
  assert.equal(await hasWorktree(storage, 'acme/app', 5), true);

  const metadata = await readWorktree(storage, folder);
  assert.equal(metadata?.role, 'reviewer');
  assert.equal(metadata?.pullRequest.number, 5);
  assert.ok(await readPullRequestBase(folder, 'main') !== undefined);

  await removeWorktree(source, storage, 'acme/app', 5);
  assert.equal(await hasWorktree(storage, 'acme/app', 5), false);
  await assert.rejects(stat(folder));
});

test('follows the base branch GitHub reports: fetches a moved tip and records a retarget', async (t) => {
  const { source, storage } = await fixture(t);
  const folder = await ensureWorktree(source, storage, provider([]), 'acme/app', pullRequest, 'reviewer');
  const origin = path.join(path.dirname(source), 'origin');
  await writeFile(path.join(origin, 'moved.ts'), 'export const moved = 1;\n');
  await git(origin, ['add', '.']);
  await git(origin, ['commit', '--quiet', '-m', 'main moves on']);
  const tip = (await executeFile('git', ['-C', origin, 'rev-parse', 'main'], { encoding: 'utf8' })).stdout.trim();

  assert.equal(await followBase(folder, 'main', tip), true);
  assert.equal((await executeFile('git', ['-C', folder, 'rev-parse', 'origin/main'], { encoding: 'utf8' })).stdout.trim(), tip);
  assert.equal(await followBase(folder, 'main', tip), false);
  await assert.rejects(followBase(folder, '--upload-pack=x', tip), /Unsupported base branch name/u);

  await recordWorktreeBase(folder, 'feature');
  assert.equal((await readWorktree(storage, folder))?.pullRequest.baseBranch, 'feature');
});

test('keeps PR worktrees under the checkout\'s .claude/worktrees, hidden from Git without touching .gitignore', async (t) => {
  const { source } = await fixture(t);
  const storage = await repositoryStorage(source);
  assert.equal(storage, path.join(await realpath(source), '.claude', 'worktrees', 'diffguide'));

  await ensureWorktree(source, storage, { ...provider([]), checkout: detached }, 'acme/app', pullRequest, 'author');
  await ensureWorktree(source, storage, { ...provider([]), checkout: detached }, 'acme/app', { ...pullRequest, number: 6 }, 'author');
  const exclude = await readFile(path.join(source, '.git', 'info', 'exclude'), 'utf8');
  assert.equal(exclude.split('\n').filter((line) => line === '/.claude/worktrees/diffguide/').length, 1);
  const { stdout } = await executeFile('git', ['-C', source, 'status', '--porcelain'], { encoding: 'utf8' });
  assert.equal(stdout, '');
});

test('moves worktrees out of the Git folder with their changes and comments', async (t) => {
  const { source } = await fixture(t);
  const storage = await repositoryStorage(source);
  assert.ok(storage !== undefined);
  const legacy = path.join(source, '.git', 'pair-review', 'worktrees');
  const old = await ensureWorktree(source, legacy, provider([]), 'acme/app', pullRequest, 'author');
  await writeFile(path.join(old, 'feature.ts'), 'export const feature = 2;\n');
  await mkdir(reviewDataPath(old), { recursive: true });
  await writeFile(path.join(reviewDataPath(old), 'review.json'), JSON.stringify({ version: 1, workspaceRoot: old, threads: [], events: [] }));
  await writeFile(path.join(reviewDataPath(old), 'claude-session.json'), '{}');

  assert.deepEqual(await migrateWorktrees(source, storage), []);
  const moved = worktreePath(storage, 'acme/app', 5);
  assert.equal((await readWorktree(storage, moved))?.pullRequest.number, 5);
  assert.equal(await readFile(path.join(moved, 'feature.ts'), 'utf8'), 'export const feature = 2;\n');
  assert.equal(JSON.parse(await readFile(path.join(reviewDataPath(moved), 'review.json'), 'utf8')).workspaceRoot, moved);
  await assert.rejects(stat(path.join(reviewDataPath(moved), 'claude-session.json')));
  await assert.rejects(stat(old));
  assert.deepEqual(await migrateWorktrees(source, storage), []);
});

test('moves worktrees out of the Pair Review folder with their changes and large comment stores', async (t) => {
  const { source } = await fixture(t);
  const storage = await repositoryStorage(source);
  assert.ok(storage !== undefined);
  const legacy = path.join(path.dirname(storage), 'pair-review');
  const old = await ensureWorktree(source, legacy, provider([]), 'acme/app', pullRequest, 'author');
  await writeFile(path.join(old, 'feature.ts'), 'export const feature = 2;\n');
  await mkdir(reviewDataPath(old), { recursive: true });
  await writeFile(path.join(reviewDataPath(old), 'review.json'), JSON.stringify({ version: 1, workspaceRoot: old, threads: [], events: [], padding: 'x'.repeat(100_000) }));

  assert.deepEqual(await migrateWorktrees(source, storage), []);
  const moved = worktreePath(storage, 'acme/app', 5);
  assert.equal((await readWorktree(storage, moved))?.pullRequest.number, 5);
  assert.equal(await readFile(path.join(moved, 'feature.ts'), 'utf8'), 'export const feature = 2;\n');
  assert.equal(JSON.parse(await readFile(path.join(reviewDataPath(moved), 'review.json'), 'utf8')).workspaceRoot, moved);
  await assert.rejects(stat(old));
});

test('cleans up worktrees of finished or unused PRs, but never one holding work', async (t) => {
  const { source } = await fixture(t);
  const storage = await repositoryStorage(source);
  assert.ok(storage !== undefined);
  const state = new Map([[5, { open: false, merged: true }], [6, { open: true, merged: false }], [7, { open: true, merged: false }], [8, { open: false, merged: false }]]);
  const host: Forge = { ...provider([]), checkout: detached, details: async (number) => ({ ...state.get(number) }) as never };
  for (const number of state.keys()) await ensureWorktree(source, storage, host, 'acme/app', { ...pullRequest, number }, 'author');
  const longAgo = new Date(Date.now() - 30 * 86_400_000);
  await utimes(`${worktreePath(storage, 'acme/app', 7)}.json`, longAgo, longAgo);
  await writeFile(path.join(worktreePath(storage, 'acme/app', 8), 'feature.ts'), 'unsaved work\n');
  const target = { root: source, storageRoot: storage, connect: async () => host, remove: (repository: string, number: number) => removeWorktree(source, storage, repository, number) };

  assert.deepEqual(await cleanUpWorktrees(target, 14), { removed: ['#5', '#7'], kept: ['#8'] });
  assert.equal(await hasWorktree(storage, 'acme/app', 6), true);
  assert.equal(await hasWorktree(storage, 'acme/app', 8), true);
});

test('cleans up the worktree when checkout fails', async (t) => {
  const { source, storage } = await fixture(t);
  const failing: Forge = { ...provider([]), checkout: async () => { throw new Error('checkout failed'); } };

  await assert.rejects(ensureWorktree(source, storage, failing, 'acme/app', pullRequest, 'author'), /checkout failed/u);
  await assert.rejects(stat(worktreePath(storage, 'acme/app', 5)));
  assert.equal(await hasWorktree(storage, 'acme/app', 5), false);
});

test('refuses to remove a worktree with uncommitted changes', async (t) => {
  const { source, storage } = await fixture(t);
  const folder = await ensureWorktree(source, storage, provider([]), 'acme/app', pullRequest, 'author');
  await writeFile(path.join(folder, 'feature.ts'), 'export const feature = 2;\n');

  await assert.rejects(removeWorktree(source, storage, 'acme/app', 5));
  assert.equal(await hasWorktree(storage, 'acme/app', 5), true);
});

test('ignores folders outside worktree storage and unsafe names', async (t) => {
  const { source, storage } = await fixture(t);

  assert.equal(await readWorktree(storage, source), undefined);
  await assert.rejects(ensureWorktree(source, storage, provider([]), '../escape', pullRequest, 'author'));
  await assert.rejects(ensureWorktree(source, storage, provider([]), 'acme/app', { ...pullRequest, baseBranch: '--upload-pack=x' }, 'author'));
});

test('serves both sides of a PR file from the worktree under short addresses', async (t) => {
  const { source, storage } = await fixture(t);
  const folder = await ensureWorktree(source, storage, provider([]), 'acme/app', pullRequest, 'reviewer');
  const base = await readPullRequestBase(folder, pullRequest.baseBranch);
  assert.ok(base !== undefined);
  const diffs = registerPullRequestDiffs(async () => storage);
  t.after(() => { diffs.dispose(); });
  const deleted = { originalUri: pullRequestFileUri({ repository: 'acme/app', number: 5, relativePath: 'base.ts', revision: base }) };
  const added = { modifiedUri: pullRequestFileUri({ repository: 'acme/app', number: 5, relativePath: 'feature.ts' }) };
  assert.equal(added.modifiedUri.authority, 'pr-5');
  assert.equal(added.modifiedUri.path, '/feature.ts');

  const files = workspace.fileSystems.get('diffguide-pr') as unknown as {
    readFile(uri: Uri): Promise<Uint8Array>;
    writeFile(uri: Uri, content: Uint8Array, options: object): Promise<void>;
  } | undefined;
  assert.ok(files !== undefined);
  assert.equal(Buffer.from(await files.readFile(deleted.originalUri)).toString(), 'export const base = 1;\n');
  assert.equal(Buffer.from(await files.readFile(added.modifiedUri)).toString(), 'export const feature = 1;\n');
  await files.writeFile(added.modifiedUri, Buffer.from('export const feature = 2;\n'), { create: false, overwrite: true });
  assert.equal(await readFile(path.join(folder, 'feature.ts'), 'utf8'), 'export const feature = 2;\n');
  await assert.rejects(files.writeFile(deleted.originalUri, Buffer.from('x'), { create: false, overwrite: true }), /NoPermissions/u);
});

test('opens one PR file in the native diff, or as a plain file when only one side exists', async (t) => {
  const { source, storage } = await fixture(t);
  const folder = await ensureWorktree(source, storage, provider([]), 'acme/app', pullRequest, 'reviewer');
  await writeFile(path.join(folder, 'base.ts'), 'export const base = 2;\n');
  const calls: { id: string; args: unknown[] }[] = [];
  for (const id of ['vscode.diff', 'vscode.open']) commands.handlers.set(id, (...args: unknown[]) => { calls.push({ id, args }); });
  t.after(() => { commands.handlers.delete('vscode.diff'); commands.handlers.delete('vscode.open'); });

  await openPullRequestFile(storage, 'acme/app', pullRequest, 'base.ts');
  await openPullRequestFile(storage, 'acme/app', pullRequest, 'feature.ts');

  const [diff, open] = calls;
  assert.equal(diff?.id, 'vscode.diff');
  const [original, modified, title] = diff.args as [Uri, Uri, string];
  assert.match(original.query, /rev=/u);
  assert.equal(modified.path, '/base.ts');
  assert.doesNotMatch(modified.query, /rev=/u);
  assert.equal(title, 'base.ts (#5)');
  assert.equal(open?.id, 'vscode.open');
  assert.equal((open.args[0] as Uri).path, '/feature.ts');
});

test('rejects PR file addresses that escape the worktree or use a moving revision', () => {
  const address = { repository: 'acme/app', number: 5, relativePath: 'src/a.ts', revision: 'b'.repeat(40) };
  assert.deepEqual(parsePullRequestFileUri(pullRequestFileUri(address)), address);
  assert.equal(parsePullRequestFileUri(pullRequestFileUri({ ...address, relativePath: '../secret' })), undefined);
  assert.equal(parsePullRequestFileUri(pullRequestFileUri({ ...address, revision: 'HEAD' })), undefined);
  assert.equal(parsePullRequestFileUri(pullRequestFileUri({ ...address, repository: '../../etc' })), undefined);
  const nested = { ...address, repository: 'group/sub/app' };
  assert.deepEqual(parsePullRequestFileUri(pullRequestFileUri(nested)), nested);
  assert.equal(parsePullRequestFileUri(pullRequestFileUri({ ...address, repository: 'group/../app' })), undefined);
  assert.equal(worktreePath('/store', 'group/sub/app', 5), '/store/group__sub__app/pr-5');
  assert.equal(worktreePath('/store', 'acme/app', 5), '/store/acme__app/pr-5');
});

test('retries creating the review data folder on a transient EIO and explains a lasting one', async () => {
  const failure = (code: string): NodeJS.ErrnoException => Object.assign(new Error(code), { code });
  let calls = 0;
  const flaky = async (): Promise<void> => { if (++calls < 3) throw failure('EIO'); };
  assert.equal(await createReviewData('/tmp/pr-57', flaky, 5, 0), '/tmp/pr-57.review');
  assert.equal(calls, 3);
  await assert.rejects(createReviewData('/tmp/pr-57', async () => { throw failure('EBUSY'); }, 2, 0), /Could not create \/tmp\/pr-57\.review \(EBUSY\)/u);
  let denied = 0;
  await assert.rejects(createReviewData('/tmp/pr-57', async () => { denied++; throw failure('EACCES'); }, 5, 0), /EACCES/u);
  assert.equal(denied, 1);
});

test('the poll follows a retargeted base: the diff reads against it and the page learns its files are out of date', async (t) => {
  const { source, storage } = await fixture(t);
  const folder = await ensureWorktree(source, storage, provider([]), 'acme/app', pullRequest, 'reviewer');
  const origin = path.join(path.dirname(source), 'origin');
  await git(origin, ['switch', '--quiet', '-c', 'release', 'feature']);
  await writeFile(path.join(origin, 'release.ts'), 'export const release = 1;\n');
  await git(origin, ['add', '.']);
  await git(origin, ['commit', '--quiet', '-m', 'release']);
  await git(origin, ['switch', '--quiet', 'main']);
  const tip = async (branch: string): Promise<string> => (await executeFile('git', ['-C', origin, 'rev-parse', branch], { encoding: 'utf8' })).stdout.trim();
  const version = { head: await tip('feature'), updatedAt: '', baseBranch: 'release', baseHead: await tip('release') };

  const used: string[] = [];
  const opened = { runner: { activity: { running: false } }, session: { store: { threads: [] } }, useBase: async (branch: string) => { used.push(branch); } };
  const host = { listRepositoryFiles: async () => [], fileIcons: async () => undefined };
  const page = { provider: { version: async () => version }, pullRequest, folder, role: 'reviewer', opened, host, revealed: new Set(), onCheckout: false };
  const diff = new DiffView(page as unknown as PageParts['page'], async () => undefined);
  const shown = await diff.read();
  assert.deepEqual(shown.files.map((file) => file.path), ['feature.ts']);
  const { pollGitHub } = worktreeActions({ page, diff, remote: { written: { waiting: false } } } as unknown as PageParts);

  opened.runner.activity.running = true;
  assert.deepEqual(await pollGitHub(), { reload: true, files: false, stale: true });
  assert.equal(diff.baseBranch, 'release');
  assert.deepEqual(used, ['release']);
  assert.equal((await executeFile('git', ['-C', folder, 'rev-parse', 'origin/release'], { encoding: 'utf8' })).stdout.trim(), version.baseHead);

  opened.runner.activity.running = false;
  assert.deepEqual(await pollGitHub(), { reload: true, files: true });
  assert.deepEqual((await diff.read()).files.map((file) => file.path), []);
  assert.deepEqual(await pollGitHub(), { reload: false, files: false });
});

test('the poll brings your own checkout to GitHub\'s new commits, merging edits to other lines of the same file', async (t) => {
  const { source } = await fixture(t);
  const origin = path.join(path.dirname(source), 'origin');
  const commitOnGitHub = async (text: string): Promise<string> => {
    await git(origin, ['switch', '--quiet', 'feature']);
    await writeFile(path.join(origin, 'feature.ts'), text);
    await git(origin, ['commit', '--quiet', '-am', text.split('\n')[0] ?? '']);
    await git(origin, ['update-ref', 'refs/pull/5/head', 'feature']);
    await git(origin, ['switch', '--quiet', 'main']);
    return (await executeFile('git', ['-C', origin, 'rev-parse', 'feature'], { encoding: 'utf8' })).stdout.trim();
  };
  await commitOnGitHub('one\ntwo\nthree\nfour\n');
  await git(source, ['fetch', '--quiet', 'origin']);
  await git(source, ['switch', '--quiet', 'feature']);
  await writeFile(path.join(source, 'feature.ts'), 'one\ntwo\nthree\nmine\n');
  const head = await commitOnGitHub('remote\ntwo\nthree\nfour\n');
  const baseHead = (await executeFile('git', ['-C', origin, 'rev-parse', 'main'], { encoding: 'utf8' })).stdout.trim();

  const opened = { runner: { activity: { running: false } }, session: { store: { threads: [] } }, useBase: async () => undefined };
  const host = { listRepositoryFiles: async () => [], fileIcons: async () => undefined };
  const page = { provider: { version: async () => ({ head, updatedAt: '', baseBranch: 'main', baseHead }) }, pullRequest, folder: source, role: 'author', opened, host, revealed: new Set(), onCheckout: true };
  const diff = new DiffView(page as unknown as PageParts['page'], async () => undefined);
  const { pollGitHub } = worktreeActions({ page, diff, edits: {}, remote: { written: { waiting: false } } } as unknown as PageParts);

  assert.deepEqual(await pollGitHub(), { reload: true, files: true });
  const revParse = async (...args: string[]): Promise<string> => (await executeFile('git', ['-C', source, 'rev-parse', ...args], { encoding: 'utf8' })).stdout.trim();
  assert.equal(await revParse('feature'), head);
  assert.equal(await revParse('--abbrev-ref', 'HEAD'), 'feature');
  assert.equal(await readFile(path.join(source, 'feature.ts'), 'utf8'), 'remote\ntwo\nthree\nmine\n');
});

test('the poll says why the checkout waits when GitHub is out of reach, instead of reporting a problem', async (t) => {
  const { source, storage } = await fixture(t);
  const folder = await ensureWorktree(source, storage, provider([]), 'acme/app', pullRequest, 'reviewer');
  await git(folder, ['remote', 'set-url', 'origin', path.join(storage, 'missing')]);
  const version = { head: 'f'.repeat(40), updatedAt: '', baseBranch: 'main', baseHead: 'e'.repeat(40) };
  const opened = { runner: { activity: { running: false } }, session: { store: { threads: [] } }, useBase: async () => undefined };
  const host = { listRepositoryFiles: async () => [], fileIcons: async () => undefined };
  const page = { provider: { version: async () => version }, pullRequest, folder, role: 'reviewer', opened, host, revealed: new Set(), onCheckout: false };
  const diff = new DiffView(page as unknown as PageParts['page'], async () => undefined);
  const { pollGitHub } = worktreeActions({ page, diff, remote: { written: { waiting: false } } } as unknown as PageParts);
  const result = await pollGitHub();
  assert.equal(result.problem, undefined);
  assert.match(result.waiting ?? '', /^GitHub is out of reach/u);
});

test('the poll asks Claude when GitHub\'s commits clash with your edits, runs it again with your answer, and stays put after Undo', async (t) => {
  const { source } = await fixture(t);
  const origin = path.join(path.dirname(source), 'origin');
  const commitOnGitHub = async (text: string): Promise<string> => {
    await git(origin, ['switch', '--quiet', 'feature']);
    await writeFile(path.join(origin, 'feature.ts'), text);
    await git(origin, ['commit', '--quiet', '-am', text.split('\n')[0] ?? '']);
    await git(origin, ['update-ref', 'refs/pull/5/head', 'feature']);
    await git(origin, ['switch', '--quiet', 'main']);
    return (await executeFile('git', ['-C', origin, 'rev-parse', 'feature'], { encoding: 'utf8' })).stdout.trim();
  };
  await commitOnGitHub('one\ntwo\n');
  await git(source, ['fetch', '--quiet', 'origin']);
  await git(source, ['switch', '--quiet', 'feature']);
  const local = (await executeFile('git', ['-C', source, 'rev-parse', 'HEAD'], { encoding: 'utf8' })).stdout.trim();
  await writeFile(path.join(source, 'feature.ts'), 'mine\ntwo\n');
  const head = await commitOnGitHub('remote\ntwo\n');
  const baseHead = (await executeFile('git', ['-C', origin, 'rev-parse', 'main'], { encoding: 'utf8' })).stdout.trim();

  const prompts: string[] = [];
  const runTask = async (task: AgentTask): Promise<AgentTaskResult> => {
    prompts.push(task.prompt);
    if (prompts.length === 1) return { reply: 'Which first line wins?' };
    await writeFile(path.join(task.cwd ?? '', 'feature.ts'), 'remote mine\ntwo\n');
    return {};
  };
  const opened = { runner: { activity: { running: false }, runTask }, session: { store: { threads: [] } }, useBase: async () => undefined };
  const host = { listRepositoryFiles: async () => [], fileIcons: async () => undefined };
  const page = { provider: { version: async () => ({ head, updatedAt: '', baseBranch: 'main', baseHead }) }, pullRequest, folder: source, role: 'author', opened, host, revealed: new Set(), onCheckout: true };
  const diff = new DiffView(page as unknown as PageParts['page'], async () => undefined);
  const edits = { applied: new Map(), undo: new Map(), conflictQuestion: undefined, syncQuestion: undefined as string | undefined, syncUndo: undefined as { text: string } | undefined };
  const actions = worktreeActions({ page, diff, edits, remote: { written: { waiting: false }, changed: () => undefined } } as unknown as PageParts);
  const content = (): Promise<string> => readFile(path.join(source, 'feature.ts'), 'utf8');

  assert.deepEqual((await actions.pollGitHub()).notice, { text: 'Claude needs your input to sync.', show: 'sync-question' });
  assert.equal(edits.syncQuestion, 'Which first line wins?');
  assert.equal(await content(), 'mine\ntwo\n');
  assert.equal((await actions.pollGitHub()).notice, undefined);
  assert.equal(prompts.length, 1, 'the same state does not ask Claude again');

  actions.answerSync('Keep both.');
  await actions.pollGitHub();
  assert.match(prompts[1] ?? '', /They answered:\n\nKeep both\.$/u);
  assert.equal(await content(), 'remote mine\ntwo\n');
  assert.equal(edits.syncUndo?.text, 'Claude merged your edits to feature.ts with GitHub\'s 1 new commit.');

  assert.equal(await actions.undoSync(), 'Undid the sync. Your checkout is as it was, without GitHub\'s 1 new commit.');
  assert.equal(await content(), 'mine\ntwo\n');
  assert.equal((await executeFile('git', ['-C', source, 'rev-parse', 'HEAD'], { encoding: 'utf8' })).stdout.trim(), local);
  await actions.pollGitHub();
  assert.equal(prompts.length, 2, 'Undo keeps the checkout without GitHub\'s head');
  assert.equal(await content(), 'mine\ntwo\n');
});

test('a failed Git command names its subcommand, also after -c options', async (t) => {
  const scratch = await mkdtemp(path.join(tmpdir(), 'diffguide-git-'));
  t.after(async () => { await rm(scratch, { recursive: true, force: true }); });
  await assert.rejects(runGit(scratch, ['-c', 'core.hooksPath=/dev/null', 'push', '--quiet', 'origin', 'HEAD:refs/heads/x']), /^Error: git push failed: /u);
  await assert.rejects(runGit(scratch, ['rev-parse', 'HEAD']), /^Error: git rev-parse failed: /u);
});
