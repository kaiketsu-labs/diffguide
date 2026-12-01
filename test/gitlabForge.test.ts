import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { forgetGitLabTokens, useGitLabHost } from '../src/forges/gitlab/gitlabApi.js';
import { commentPosition, diffLines, lineCode } from '../src/forges/gitlab/position.js';
import { GitLabProvider, searchFilters } from '../src/forges/gitlab/provider.js';
import { parseGitLabRemote, parseMergeRequestLink, pickGitLabRemote } from '../src/forges/gitlab/remotes.js';
import { forgeContract } from './forgeContract.js';
import { recordingFetch, replayingFetch, type Scrub } from './fakes/recordedFetch.js';

/** The calc.py hunk of the contract's change request, as GitLab's `/diffs` returns it. */
const calcDiff = '@@ -2,5 +2,5 @@ def add(a, b):\n     return a + b\n \n \n-def sub(a, b):\n-    return a - b\n+def mul(a, b):\n+    return a * b\n';
const calcHash = '2385732fb40004a3af532419dd7a384d3c9e5fe4';

test('computes GitLab\'s line codes, as GitLab itself returned them for these lines', () => {
  const lines = diffLines(calcDiff);
  const at = (side: 'old' | 'new', line: number) => lines.find((entry) => entry[side] === line && entry.kind !== 'context') ?? lines.find((entry) => entry[side] === line);
  assert.equal(lineCode('calc.py', lines, at('new', 6)!), `${calcHash}_7_6`);
  assert.equal(lineCode('calc.py', lines, at('new', 5)!), `${calcHash}_7_5`);
  assert.equal(lineCode('calc.py', lines, at('old', 5)!), `${calcHash}_5_5`);
  assert.equal(lineCode('calc.py', lines, at('new', 2)!), `${calcHash}_2_2`);
});

test('positions comments on added, removed, unchanged and unseen lines', () => {
  assert.deepEqual(commentPosition('calc.py', calcDiff, 'RIGHT', { start: 6, end: 6 }), { position_type: 'text', old_path: 'calc.py', new_path: 'calc.py', new_line: 6 });
  assert.deepEqual(commentPosition('calc.py', calcDiff, 'LEFT', { start: 5, end: 5 }), { position_type: 'text', old_path: 'calc.py', new_path: 'calc.py', old_line: 5 });
  assert.deepEqual(commentPosition('calc.py', calcDiff, 'RIGHT', { start: 2, end: 2 }), { position_type: 'text', old_path: 'calc.py', new_path: 'calc.py', old_line: 2, new_line: 2 });
  // Line 40 lies past the hunk, where old and new line up again.
  assert.deepEqual(commentPosition('calc.py', '@@ -1,2 +1,3 @@\n a\n+b\n c\n', 'RIGHT', { start: 40, end: 40 }), { position_type: 'text', old_path: 'calc.py', new_path: 'calc.py', old_line: 39, new_line: 40 });
  assert.deepEqual(commentPosition('NOTES.md', '', 'RIGHT', undefined), { position_type: 'file', old_path: 'NOTES.md', new_path: 'NOTES.md' });
  const ranged = commentPosition('calc.py', calcDiff, 'RIGHT', { start: 5, end: 6 });
  assert.deepEqual(ranged['line_range'], {
    start: { line_code: `${calcHash}_7_5`, type: 'new', new_line: 5 },
    end: { line_code: `${calcHash}_7_6`, type: 'new', new_line: 6 },
  });
});

test('reads GitLab remotes and MR links, nested groups included', () => {
  assert.deepEqual(parseGitLabRemote('git@gitlab.com:group/sub/project.git'), { host: 'gitlab.com', path: 'group/sub/project' });
  assert.deepEqual(parseGitLabRemote('https://gitlab.example.com/a/b'), { host: 'gitlab.example.com', path: 'a/b' });
  assert.equal(parseGitLabRemote('https://gitlab.com/only'), undefined);
  const config = 'remote.origin.url git@github.com:owner/name.git\nremote.work.url ssh://git@gitlab.example.com:2222/team/app.git';
  assert.deepEqual(pickGitLabRemote(config, (host) => host === 'gitlab.example.com'), { host: 'gitlab.example.com', path: 'team/app' });
  assert.equal(pickGitLabRemote(config, () => false), undefined);
  assert.deepEqual(parseMergeRequestLink('https://gitlab.com/group/sub/project/-/merge_requests/57/diffs#note_1'), { host: 'gitlab.com', owner: 'group/sub', name: 'project', number: 57 });
  assert.deepEqual(parseMergeRequestLink('group/project!12'), { owner: 'group', name: 'project', number: 12 });
  assert.equal(parseMergeRequestLink('https://github.com/owner/name/pull/3'), undefined);
});

test('turns the sidebar\'s search words into GitLab filters', () => {
  assert.deepEqual(searchFilters('is:pr is:open author:@me head:feature/x sort:updated-desc fix login', 'me'), {
    sort: 'UPDATED_DESC', state: 'opened', authorUsername: 'me', sourceBranches: ['feature/x'], search: 'fix login',
  });
});

const recording = join('test', 'fixtures', 'gitlab-contract.json');
const scrubbedPath = 'diffguide/forge-contract';
const scrubbedUser = 'reviewer';

/**
 * Runs against a live GitLab project when DIFFGUIDE_GITLAB_PROJECT (a project path) and GITLAB_TOKEN are set, and records the exchanges;
 * otherwise replays that recording. The project needs a `feature/multiply` branch with the change the contract expects.
 */
test('GitLab meets the Forge contract', async (t) => {
  const live = process.env['DIFFGUIDE_GITLAB_PROJECT'];
  const token = process.env['GITLAB_TOKEN'] ?? '';
  const original = globalThis.fetch;
  useGitLabHost({ token: async () => token === '' ? 'replay' : token, forgetToken: async () => undefined, hosts: () => [] });
  forgetGitLabTokens();
  GitLabProvider.forget();
  let finish = (): void => undefined;
  let subject: { number: number; head: string; base: string; spare: string };
  if (live !== undefined) {
    subject = await openSubject(live, token);
    const scrub = await scrubber(live, token);
    const recorder = recordingFetch(scrub, 2000);
    globalThis.fetch = recorder.fetch;
    finish = () => { recorder.save(recording, subject); };
  } else {
    const replay = replayingFetch(recording);
    subject = replay.meta as typeof subject;
    globalThis.fetch = replay.fetch;
    finish = () => { assert.equal(replay.unused(), 0, 'every recorded request was made'); };
  }
  delete process.env['GITLAB_TOKEN'];
  const workspace = mkdtempSync(join(tmpdir(), 'diffguide-gitlab-'));
  execFileSync('git', ['init', '--quiet', workspace]);
  execFileSync('git', ['-C', workspace, 'remote', 'add', 'origin', `https://gitlab.com/${live ?? scrubbedPath}.git`]);
  try {
    const forge = await GitLabProvider.connect(workspace);
    await forgeContract(t, { forge, repository: live ?? scrubbedPath, ...subject });
    finish();
  } finally {
    globalThis.fetch = original;
    if (token !== '') process.env['GITLAB_TOKEN'] = token;
  }
});

async function api(token: string, path: string, method = 'GET', body?: unknown): Promise<Record<string, unknown>> {
  const response = await fetch(`https://gitlab.com/api/v4/${path}`, {
    method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (!response.ok) throw new Error(`${method} ${path} failed (${response.status}): ${await response.text()}`);
  return await response.json() as Record<string, unknown>;
}

/** The commit before `feature/multiply` in the recorded project; merges land on a branch made from it, so every run starts from the same diff. */
const baseCommit = '357e1a245a168011ed4646f7bed82cc10acae792';

/** New head and base branches with their own MR, so every recording starts from the same state. */
async function openSubject(project: string, token: string): Promise<{ number: number; head: string; base: string; spare: string }> {
  const base = `projects/${encodeURIComponent(project)}`;
  const stamp = Date.now().toString(36);
  const head = `contract-${stamp}`;
  const target = `contract-base-${stamp}`;
  await api(token, `${base}/repository/branches?branch=${target}&ref=${baseCommit}`, 'POST');
  await api(token, `${base}/repository/branches?branch=${head}&ref=feature/multiply`, 'POST');
  const created = await api(token, `${base}/merge_requests`, 'POST', { source_branch: head, target_branch: target, title: 'Contract subject', description: 'Multiply instead of subtract.' });
  // GitLab computes the diff in the background; the contract reads it right away.
  for (let tries = 0; tries < 30; tries++) {
    const status = (await api(token, `${base}/merge_requests/${String(created['iid'])}`))['detailed_merge_status'];
    const diffs = await (await fetch(`https://gitlab.com/api/v4/${base}/merge_requests/${String(created['iid'])}/diffs`, { headers: { Authorization: `Bearer ${token}` } })).json() as unknown[];
    if (status !== 'preparing' && status !== 'checking' && diffs.length === 3) break;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  return { number: created['iid'] as number, head, base: target, spare: `spare-${stamp}` };
}

/** Replace the project path, the viewer's names and ids, emails and avatar hashes, in every spelling the API uses. */
async function scrubber(project: string, token: string): Promise<Scrub> {
  const user = await api(token, 'user');
  const projectInfo = await api(token, `projects/${encodeURIComponent(project)}`);
  const pairs: [string, string][] = [
    [project, scrubbedPath],
    [encodeURIComponent(project), encodeURIComponent(scrubbedPath)],
    [String(user['username']), scrubbedUser],
    [String(user['name']), 'Reviewer'],
    [String(projectInfo['name']), 'forge-contract'],
  ];
  // Ids appear bare, quoted, in global ids and in URLs, so replace the number wherever it stands alone.
  const ids: [RegExp, string][] = [[new RegExp(`\\b${String(user['id'])}\\b`, 'gu'), '1000'], [new RegExp(`\\b${String(projectInfo['id'])}\\b`, 'gu'), '2000']];
  const namespace = String(object(projectInfo['namespace'])['name'] ?? '');
  if (namespace !== '') pairs.push([namespace, 'Reviewer']);
  // The viewer's MR lists span every project they work in; only the contract's project may reach the recording.
  const onlyThisProject = (text: string): string => {
    if (!text.includes('MergeRequests')) return text;
    try {
      const parsed = JSON.parse(text) as { data?: { currentUser?: Record<string, unknown> } };
      for (const value of Object.values(parsed.data?.currentUser ?? {})) {
        const connection = object(value);
        if (Array.isArray(connection['nodes'])) connection['nodes'] = (connection['nodes'] as unknown[]).filter((node) => object(object(node)['project'])['fullPath'] === project);
      }
      return JSON.stringify(parsed);
    } catch {
      return text;
    }
  };
  const author = execFileSync('git', ['config', 'user.name'], { encoding: 'utf8' }).trim();
  if (author !== '') pairs.push([author, 'Reviewer']);
  return (text) => {
    let result = onlyThisProject(text);
    for (const [from, to] of pairs) result = result.replaceAll(from, to);
    for (const [from, to] of ids) result = result.replaceAll(from, to);
    return result
      // Project details carry credentials such as `runners_token`.
      .replaceAll(/"(\w*token\w*)":"[^"]*"/giu, '"$1":"[redacted]"')
      .replaceAll(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/gu, 'reviewer@example.com')
      .replaceAll(/https:\/\/secure\.gravatar\.com\/avatar\/[\da-f]+/gu, 'https://secure.gravatar.com/avatar/0');
  };
}

function object(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? value as Record<string, unknown> : {};
}
