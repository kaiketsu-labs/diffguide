import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type { Forge, RemoteThread } from '../src/core/forge.js';

/**
 * A fresh change request the contract may change and merge: it adds NOTES.md, deletes README.md, and in calc.py keeps line 2,
 * replaces old line 5 with new line 5 and changes line 6.
 */
export interface ContractSubject { readonly forge: Forge; readonly repository: string; readonly number: number; readonly head: string; readonly base: string; readonly spare: string }

/** Reads right after a create or delete may trail it by seconds on a live host, so read until `done` holds; replays stop at the same answer. */
async function eventually<T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
  let value = await read();
  for (let tries = 0; tries < 60 && !done(value); tries++) {
    if (process.env['DIFFGUIDE_GITLAB_PROJECT'] !== undefined) await new Promise((resolve) => setTimeout(resolve, 1000));
    value = await read();
  }
  return value;
}

async function branchListed(forge: Forge, branch: string, expected: boolean): Promise<boolean> {
  return (await eventually(() => forge.branches(), (names) => names.includes(branch) === expected)).includes(branch);
}

const onLine = (threads: readonly RemoteThread[], path: string, side: 'LEFT' | 'RIGHT', end: number): RemoteThread | undefined =>
  threads.find((thread) => thread.path === path && thread.side === side && thread.endLine === end && thread.scope === undefined);

/** Every Forge method on a live change request, in an order where each write is read back. */
export async function forgeContract(t: TestContext, { forge, repository, number, head, base, spare }: ContractSubject): Promise<void> {
  await t.test('reads the repository and the change request', async () => {
    assert.equal((await forge.readRepository()).name, repository);
    const summary = await forge.pullRequest(number);
    assert.equal(summary?.number, number);
    assert.equal(summary?.headBranch, head);
    assert.equal(summary?.baseBranch, base);
    assert.equal((await forge.pullRequest(999_999)), undefined);
    assert.ok((await forge.listMine()).some((each) => each.number === number), 'listMine has the viewer\'s MR');
    assert.ok(Array.isArray(await forge.listReviewRequested()));
  });

  await t.test('lists changed files with their kind and line counts', async () => {
    const files = new Map((await forge.listFiles(number)).map((file) => [file.path, file]));
    assert.deepEqual(files.get('NOTES.md'), { path: 'NOTES.md', additions: 1, deletions: 0, change: 'added' });
    assert.equal(files.get('README.md')?.change, 'deleted');
    assert.deepEqual(files.get('calc.py'), { path: 'calc.py', additions: 2, deletions: 2, change: 'modified' });
    assert.equal((await forge.viewedFiles(number)).size, 0);
    await forge.setViewed(number, 'calc.py', true);
  });

  await t.test('reads details', async () => {
    const details = await forge.details(number);
    assert.equal(details.open, true);
    assert.equal(details.merged, false);
    assert.equal(details.canEdit, true);
    assert.equal(details.viewerIsAuthor, true);
    assert.ok(details.mergeMethods.length > 0);
    assert.equal(details.pendingComments, undefined);
  });

  await t.test('posts comments on added, removed, ranged and whole-file lines', async () => {
    for (const [side, lines, body] of [['RIGHT', { start: 6, end: 6 }, 'on new line 6'], ['LEFT', { start: 5, end: 5 }, 'on old line 5'], ['RIGHT', { start: 5, end: 6 }, 'on new lines 5-6']] as const) {
      const url = await forge.publishComment(number, { path: 'calc.py', body, commitId: '', side, lines }, false);
      assert.match(url, /^https:\/\//u);
    }
    await forge.publishComment(number, { path: 'NOTES.md', body: 'on the whole file', commitId: '', side: 'RIGHT' }, false);
    const threads = await forge.threads(number);
    assert.equal(onLine(threads, 'calc.py', 'RIGHT', 6)?.comments[0]?.body, 'on new line 6');
    assert.equal(onLine(threads, 'calc.py', 'LEFT', 5)?.comments[0]?.body, 'on old line 5');
    const ranged = threads.find((thread) => thread.comments[0]?.body === 'on new lines 5-6');
    assert.deepEqual([ranged?.side, ranged?.startLine, ranged?.endLine], ['RIGHT', 5, 6]);
    assert.equal(threads.find((thread) => thread.path === 'NOTES.md')?.scope, 'file');
    assert.ok(threads.every((thread) => !thread.pending && !thread.resolved && !thread.outdated));
  });

  await t.test('keeps a pending comment on an unchanged line until discarded', async () => {
    await forge.publishComment(number, { path: 'calc.py', body: 'pending on line 2', commitId: '', side: 'RIGHT', lines: { start: 2, end: 2 } }, true);
    const pending = (await forge.threads(number)).find((thread) => thread.pending);
    assert.deepEqual([pending?.path, pending?.endLine, pending?.comments[0]?.body], ['calc.py', 2, 'pending on line 2']);
    assert.equal((await forge.details(number)).pendingComments, 1);
    await forge.discardPendingReview(number);
    assert.equal((await forge.threads(number)).some((thread) => thread.pending), false);
  });

  await t.test('publishes pending comments when the review is submitted', async () => {
    await forge.publishComment(number, { path: 'calc.py', body: 'reviewed line 2', commitId: '', side: 'RIGHT', lines: { start: 2, end: 2 } }, true);
    await forge.submitReview(number, 'comment', 'review summary');
    const threads = await forge.threads(number);
    assert.equal(onLine(threads, 'calc.py', 'RIGHT', 2)?.comments[0]?.body, 'reviewed line 2');
    assert.equal(threads.some((thread) => thread.pending), false);
    const timeline = (await forge.conversation(number)).timeline;
    assert.ok(timeline.some((item) => item.kind === 'comment' && item.body === 'review summary'));
  });

  await t.test('replies, resolves, reacts, edits and deletes in a thread', async () => {
    const thread = onLine(await forge.threads(number), 'calc.py', 'RIGHT', 6);
    assert.ok(thread !== undefined);
    await forge.replyToThread(thread.id, 'a reply');
    await forge.resolveThread(thread.id, true);
    let current = (await forge.threads(number)).find((each) => each.id === thread.id);
    assert.equal(current?.resolved, true);
    assert.deepEqual(current?.comments.map((comment) => comment.body), ['on new line 6', 'a reply']);
    await forge.resolveThread(thread.id, false);
    const first = thread.comments[0];
    assert.ok(first !== undefined);
    await forge.react(first.id, 'ROCKET', true);
    current = (await forge.threads(number)).find((each) => each.id === thread.id);
    assert.deepEqual(current?.comments[0]?.reactions, [{ content: 'ROCKET', count: 1, viewerReacted: true }]);
    assert.equal(current?.resolved, false);
    await forge.react(first.id, 'ROCKET', false);
    await forge.editComment('reviewComment', first.id, 'edited on line 6');
    const reply = current?.comments[1];
    assert.ok(reply !== undefined);
    await forge.deleteComment(reply.id);
    current = (await forge.threads(number)).find((each) => each.id === thread.id);
    assert.deepEqual(current?.comments.map((comment) => [comment.body, comment.edited, comment.reactions.length]), [['edited on line 6', true, 0]]);
  });

  await t.test('adds, edits and deletes a comment on the change request', async () => {
    const url = await forge.addComment(number, 'top-level comment');
    assert.match(url, /^https:\/\//u);
    const find = async (body: string) => (await forge.conversation(number)).timeline.find((item) => item.kind === 'comment' && item.body === body);
    const added = await find('top-level comment');
    assert.ok(added !== undefined && added.kind === 'comment');
    await forge.editComment('issue', added.id, 'edited top-level comment');
    assert.ok(await find('edited top-level comment'));
    await forge.deleteIssueComment(added.id);
    assert.equal(await find('edited top-level comment'), undefined);
  });

  await t.test('reacts to the description', async () => {
    const { description } = await forge.conversation(number);
    await forge.react(description.id, 'HEART', true);
    assert.deepEqual((await forge.conversation(number)).description.reactions, [{ content: 'HEART', count: 1, viewerReacted: true }]);
    await forge.react(description.id, 'HEART', false);
  });

  await t.test('edits title, draft state, reviewers and labels', async () => {
    const viewer = (await forge.conversation(number)).viewerLogin;
    await forge.editPullRequest(number, { title: 'Contract: edited title', assignees: [viewer] });
    await forge.setDraft(number, true);
    let details = await forge.details(number);
    assert.deepEqual([details.title, details.draft, details.assignees], ['Contract: edited title', true, [viewer]]);
    await forge.setDraft(number, false);
    await forge.requestReviewers(number, { users: [viewer], teams: [] });
    details = await forge.details(number);
    assert.equal(details.draft, false);
    assert.ok(details.reviewers.some((reviewer) => reviewer.name === viewer));
    await forge.removeReviewers(number, { users: [viewer], teams: [] });
    await forge.editPullRequest(number, { assignees: [] });
    details = await forge.details(number);
    assert.deepEqual([details.reviewers.some((reviewer) => reviewer.name === viewer), details.assignees], [false, []]);
  });

  await t.test('reads pickers, branches, Markdown and versions', async () => {
    const viewer = (await forge.conversation(number)).viewerLogin;
    assert.ok((await forge.pickerOptions()).users.includes(viewer));
    const branches = await forge.branches();
    assert.ok(branches.includes('main') && branches.includes(head));
    assert.match(await forge.renderMarkdown('**bold**'), /<strong[^>]*>bold<\/strong>/u);
    const version = await forge.version(number);
    assert.equal(version.head, (await forge.pullRequest(number))?.headOid);
    assert.equal(await forge.version(number, version), version, 'an unchanged MR answers 304');
    const list = await forge.listVersion();
    assert.equal(await forge.listVersion(list), list);
  });

  await t.test('searches and counts open change requests', async () => {
    assert.ok((await forge.search('is:open')).some((each) => each.number === number));
    assert.ok((await forge.search(`is:open author:@me head:${head}`)).some((each) => each.number === number));
    assert.ok(await forge.openCount() >= 1);
    assert.deepEqual((await forge.openPullRequests([number])).map((each) => each.number), [number]);
    assert.equal((await forge.pullRequestForBranch(head))?.number, number);
    assert.equal((await forge.linkedState(number))?.state, 'open');
    assert.ok(Array.isArray(await forge.crossReferences(number)));
  });

  await t.test('reads the merge box', async () => {
    const conversation = await forge.conversation(number);
    assert.equal(conversation.merge.headOid, (await forge.pullRequest(number))?.headOid);
    assert.ok(['clean', 'blocked', 'unknown'].includes(conversation.merge.state));
    assert.equal(conversation.merge.headDeleted, false);
    assert.ok(['admin', 'maintain'].includes(conversation.permission));
  });

  await t.test('approves, merges and reverts', async () => {
    await forge.submitReview(number, 'approve', '');
    const viewer = (await forge.conversation(number)).viewerLogin;
    const details = await forge.details(number);
    assert.ok(details.reviewers.some((reviewer) => reviewer.name === viewer && reviewer.state === 'approved'));
    const method = details.mergeMethods[0];
    assert.ok(method !== undefined);
    await forge.merge(number, method);
    assert.equal((await forge.details(number)).merged, true);
    assert.equal((await forge.linkedState(number))?.state, 'merged');
    const revert = await forge.revert(number);
    const reverted = await eventually(() => forge.pullRequest(revert.number), (found) => found !== undefined);
    assert.equal(reverted?.title, 'Revert "Contract: edited title"');
    await forge.editPullRequest(revert.number, { state: 'closed' });
    assert.equal((await forge.linkedState(revert.number))?.state, 'closed');
    if (reverted !== undefined) await forge.deleteBranch(reverted.headBranch);
  });

  await t.test('restores a branch and opens a draft from it', async () => {
    const oid = (await forge.version(number)).head;
    await forge.restoreBranch(spare, oid);
    assert.equal(await branchListed(forge, spare, true), true);
    const draft = await forge.createDraft(spare, 'Contract draft', 'draft body');
    const summary = await eventually(() => forge.pullRequest(draft.number), (found) => found !== undefined);
    assert.equal(summary?.draft, true);
    await forge.changeBase(draft.number, base);
    assert.equal((await eventually(() => forge.pullRequest(draft.number), (found) => found?.baseBranch === base))?.baseBranch, base);
    await forge.editPullRequest(draft.number, { state: 'closed' });
    await forge.deleteBranch(spare);
    assert.equal(await branchListed(forge, spare, false), false);
  });

  await t.test('refuses what the code host cannot do', async () => {
    if (forge.features.updateBranchMethods.includes('merge')) return;
    await assert.rejects(forge.updateBranch(number, 'merge'));
  });
}
