import type { AgentStep } from '../../src/core/agent.js';
import { reviewers } from '../../src/core/contracts.js';
import { type ForgeFeatures, githubFeatures } from '../../src/core/forge.js';
import { changeBlocks } from '../../src/core/prAnalysis.js';
import type { DiffLine, FileDiff } from '../../src/core/unifiedDiff.js';
import { openingOverviewState } from '../../src/page/overviewState.js';
import type { ExtensionMessage, OverviewState } from '../../src/page/protocol.js';
import { githubCodeHtml } from '../../src/page/preview/githubCode.js';

/** One render: the page's state and messages, the saved page state, and the steps that take screenshots. */
export interface Scene {
  readonly state: OverviewState;
  readonly messages: readonly ExtensionMessage[];
  /** What `acquireVsCodeApi().getState()` returns, such as `{ view: 'code', order: 'guide' }`. */
  readonly saved?: Record<string, unknown>;
  readonly width?: number;
  readonly height?: number;
  /** Show the agent panel open; scenes show it folded unless they set this. */
  readonly agentPanel?: boolean;
  readonly steps: readonly Step[];
}

/** Runs in order: send, click, fill, press, scroll, hover, wait, then the checks, then shoot. `shot` names the PNG. */
export interface Step {
  /** A host message to deliver, such as the state after an action the page posted. */
  readonly send?: ExtensionMessage;
  /** A selector whose text to select and let go of, as a drag over it would. */
  readonly select?: string;
  /** Two selectors: press the mouse in the first's text, drag to the second's and let go. */
  readonly drag?: readonly [string, string];
  readonly click?: string;
  /** Click a selector and fail unless the popup it opens grows in through the shared `.pop` animation. */
  readonly grows?: string;
  /** A selector and the text to type into it, replacing what it holds. */
  readonly fill?: readonly [string, string];
  /** A key or chord for the focused element, in Playwright's names, such as `ControlOrMeta+F`. */
  readonly press?: string;
  readonly hover?: string;
  /** A selector to focus, as Tab would. */
  readonly focus?: string;
  readonly scroll?: number;
  readonly scrollTo?: string;
  /** A selector to scroll to the middle of the view. */
  readonly center?: string;
  readonly wait?: number;
  readonly shot?: string;
  readonly full?: boolean;
  /** A selector that must match; with `text`, its text must contain that; with `count`, it must match that many. */
  readonly expect?: string;
  readonly count?: number;
  readonly text?: string;
  /** A selector that must not match. */
  readonly absent?: string;
  /** An input's selector and the value it must hold. */
  readonly value?: readonly [string, string];
  /** A CSS highlight's name and the text its ranges on the page mark, joined by `|`. */
  readonly highlight?: readonly [string, string];
  /** A selector whose top must not move through this step's send, click and scroll. */
  readonly stay?: string;
  /** A selector whose place in the page, not in the window, must not move through this step, so nothing above it grows or shrinks. */
  readonly stayInPage?: string;
  /** A selector whose top on screen must not move more than half a pixel through this step, such as actions that hold still while the page scrolls. */
  readonly fixed?: string;
  /** Two selectors: the first must start at or below the bottom of the second, so it does not draw over it. */
  readonly below?: readonly [string, string];
  /** Two selectors: the first must start at or right of the end of the second, so they do not overlap on a row. */
  readonly after?: readonly [string, string];
  /** Two selectors and a gap in pixels: the first must start right of the second's end, at most that far from it. */
  readonly next?: readonly [string, string, number];
  /** Two selectors and a CSS property: both elements must compute the same value, such as two thread lines of one color. */
  readonly same?: readonly [string, string, string];
  /** Two selectors and a tolerance in pixels: their right edges must line up, as a card's does with the header above it. */
  readonly flush?: readonly [string, string, number];
  /** Two selectors and a tolerance in pixels: their left edges must line up, as a menu's does with the button that opens it. */
  readonly leftFlush?: readonly [string, string, number];
  /** Two selectors and a CSS property: the elements must compute different values, such as a card's background and the code's. */
  readonly differs?: readonly [string, string, string];
  /** A selector and a gap in pixels: at least two matches, each at least that far below the one before, so rows do not run together. */
  readonly apart?: readonly [string, number];
  /** A row selector and a button selector: no row holds more than one matching button, such as one filled button per row. */
  readonly single?: readonly [string, string];
  /** A selector and the most pixels tall it may be, such as a row that must not wrap. */
  readonly tallest?: readonly [string, number];
  /** A selector, pseudo-element, CSS property and expected computed value. */
  readonly css?: readonly [string, string, string, string];
  /** Two selectors whose vertical centers must line up, as on one row. */
  readonly level?: readonly [string, string];
  /** Two selectors whose horizontal centers must line up, such as a popover under its button. */
  readonly centered?: readonly [string, string];
  /** A selector whose whole box must lie inside the window, such as a menu that opens near its bottom edge. */
  readonly onScreen?: string;
  /** A selector whose box must end at the window's bottom edge, such as a sticky column whose border runs to the bottom. */
  readonly reachesBottom?: string;
  /** Two selectors and a gap in pixels: the first must sit inside the second's height with at least that much room above and below, so it does not crowd the row's edges. */
  readonly room?: readonly [string, string, number];
  /** What the user hits at the middle of this selector is inside it: nothing covers it and no ancestor clips it. */
  readonly topmost?: string;
  /** The page, or the element this selector names, must not scroll sideways: nothing may stick out past its right edge. */
  readonly noScroll?: true | string;
  /** Two selectors whose text must rest on the same baseline, such as a label and its value in one row. */
  readonly baseline?: readonly [string, string];
  /** Two selectors: the first one's contents must lie within the second's box horizontally; the same selector twice catches text spilling out of its box. */
  readonly inside?: readonly [string, string];
}

const now = Date.now();
const ago = (minutes: number): string => new Date(now - minutes * 60_000).toISOString();

const lines = (from: number, count: number, kind: DiffLine['kind'], text: (line: number) => string): DiffLine[] =>
  Array.from({ length: count }, (_, index) => ({
    kind, html: text(from + index),
    ...kind !== 'add' ? { oldLine: from + index } : {},
    ...kind !== 'del' ? { newLine: from + index } : {},
  }));

const file = (path: string): FileDiff => ({
  path, change: 'modified', binary: false, additions: 6, deletions: 2,
  hunks: [{ header: '@@ -1,20 +1,24 @@', lines: [
    ...lines(1, 4, 'context', (n) => `  <span class="hljs-keyword">const</span> value${n} = compute(${n});`),
    ...lines(5, 2, 'del', (n) => `  <span class="hljs-keyword">return</span> legacy(${n});`),
    ...lines(5, 6, 'add', (n) => `  <span class="hljs-keyword">if</span> (!user) <span class="hljs-keyword">return</span> <span class="hljs-literal">null</span>; <span class="hljs-comment">// ${n}</span>`),
    ...lines(11, 14, 'context', (n) => `  <span class="hljs-keyword">const</span> value${n} = compute(${n});`),
  ] }],
});

/** A PR too large to draw in one frame: its diffs below the first screen are drawn over the next frames. */
const manyFiles: FileDiff[] = Array.from({ length: 300 }, (_, index) => ({
  ...file(`src/many/file${String(index).padStart(3, '0')}.ts`), ...index === 1 ? { generated: true as const } : {},
  hunks: [{ header: '@@ -1,400 +1,400 @@', lines: lines(1, 400, 'context', (n) => `  <span class="hljs-keyword">const</span> value${n} = compute(${n});`) }],
}));

const files = [file('src/auth/user.ts'), file('src/auth/token.ts'), file('src/api/client.ts'), file('README.md')];

/** The signature Claude's guide uses to find a file's one change block. */
const signatureOf = (path: string): string => changeBlocks(files).find((block) => block.path === path)?.signature ?? '';

const thread = (id: string, path: string, line: number, title: string, minutes: number, resolved = false): OverviewState['threads'][number] => ({
  id, location: `${path}:${line}`, text: 'Is this null check needed here?', status: resolved ? 'Resolved' : 'Answered',
  path, side: 'new', startLine: line, endLine: line, resolved, title,
  messages: [
    { author: 'human', html: '<p>Is this null check needed here?</p>', createdAt: ago(minutes + 2), intent: 'ask' },
    { author: 'claude', html: '<p>Yes. <code>parse</code> returns <code>undefined</code> for empty input, so the caller would throw.</p>', createdAt: ago(minutes), model: 'claude-opus-5-5' },
  ],
  ...resolved ? {} : { newAnswer: ago(minutes) },
});

/** A PR with GitHub details, two reviewers, failing and passing checks, three Local threads and an unpushed commit. */
export const pullRequest: OverviewState = {
  title: '#42 Fix parser', number: 42, heading: 'Fix parser', author: 'octo', headBranch: 'fix/parser', baseBranch: 'main',
  url: 'https://github.com/acme/app/pull/42', features: githubFeatures, createdAt: ago(600), updatedAt: ago(5),
  changes: { additions: 24, deletions: 8, files: files.length }, reviewed: { done: 1, total: files.length },
  viewed: ['README.md'], read: [],
  claude: { text: 'Idle', running: false, retry: false },
  threads: [
    thread('11111111-1111-1111-1111-111111111111', 'src/auth/user.ts', 7, 'Null check in parseUser', 2),
    thread('22222222-2222-2222-2222-222222222222', 'src/auth/user.ts', 12, 'Rename legacy helper', 30, true),
    thread('33333333-3333-3333-3333-333333333333', 'src/api/client.ts', 8, 'Retry on timeout', 5),
  ],
  github: [],
  details: {
    bodyHtml: '<p>Handles empty input in <code>parseUser</code> and retries the API client on timeout.</p>', title: 'Fix parser',
    body: 'Handles empty input in `parseUser` and retries the API client on timeout.', open: true, merged: false, draft: false,
    canEdit: true, branchDeletable: true, labels: [{ name: 'bug', color: 'd73a4a' }], assignees: ['octo'], mergeable: 'yes',
    viewerIsAuthor: true, viewerAvatarUrl: '', mergeMethods: ['squash', 'merge'],
    reviewers: [{ name: 'alice', state: 'approved' }, { name: 'bob', state: 'requested' }],
    checks: [{ name: 'Check', state: 'success' }, { name: 'Pre-commit', state: 'failure' }],
  },
  conversation: {
    timeline: [
      { kind: 'commit', id: 'c1', oid: 'a'.repeat(40), headline: 'fix(parser): handle empty input', message: '', author: 'octo', avatarUrl: '', createdAt: ago(300), checks: 'success' },
      { kind: 'comment', id: 'k1', author: 'alice', avatarUrl: '', createdAt: ago(120), bodyHtml: '<p>Looks good once the retry has a cap.</p>', body: 'Looks good once the retry has a cap.',
        canEdit: false, canDelete: false, canHide: false, canReact: true, edited: false, reactions: [] },
    ],
    description: { id: 'd1', reactions: [], canReact: true }, viewerLogin: 'octo', permission: 'admin',
    merge: { state: 'clean', reviewDecision: 'approved', canUpdateBranch: false, canBypass: false, canEnableAutoMerge: false, canDisableAutoMerge: false,
      autoMergeAllowed: false, mergeQueue: false, headOid: 'a'.repeat(40), headDeleted: false },
    checks: [], linkedIssues: [{ number: 7, title: 'Parser throws on empty input', url: 'https://github.com/acme/app/issues/7', open: true }],
    reviewIds: {}, commitDefaults: { squashTitle: 'PR_TITLE', squashBody: 'PR_BODY', mergeTitle: 'PR_TITLE', mergeBody: 'PR_BODY' }, awaitingApproval: [],
  },
  analysis: {
    running: false, stale: false,
    result: {
      head: 'a'.repeat(40), createdAt: ago(60), overview: 'Adds null handling to user parsing and a retry to the API client. Risk sits in the token refresh path.',
      files: [{ path: 'src/auth/user.ts', note: 'Holds the behavior change.' }],
      groups: [{ severity: 'significant', title: 'Parsing and retries', steps: [
        { blocks: [{ path: 'src/auth/user.ts', signature: signatureOf('src/auth/user.ts') }], title: 'user.ts null check', note: 'Returns null for empty input instead of throwing.',
          refs: [{ text: 'null for empty input', path: 'src/auth/user.ts', from: 5, to: 7 }, { text: 'throwing', path: 'src/auth/user.ts', from: 90, to: 91 }] },
        { blocks: [{ path: 'src/api/client.ts', signature: signatureOf('src/api/client.ts') }], title: 'client.ts retry', note: 'Retries a request once on timeout.' },
      ] }],
    },
  },
  unpushed: [{ oid: 'f'.repeat(40), subject: 'Use the configured limit', author: 'claude', createdAt: ago(10), files: 1, additions: 2, deletions: 1 }],
  local: { 'src/api/client.ts': 'unpushed' },
  linked: [],
};

/** The same PR while Claude works on a thread. */
export const working: OverviewState = {
  ...pullRequest,
  claude: { text: 'Reading src/api/client.ts', running: true, retry: false, progress: { startedAt: now - 20_000, steps: [
    { verb: 'Read', target: 'src/api/client.ts', detail: 'Read 120 lines', done: true },
    { verb: 'Edit', target: 'src/api/client.ts', done: false },
  ] } },
};

/** Claude answering the thread in `path` with `count` steps so far. */
function threadWorking(count: number, path = 'src/auth/user.ts'): OverviewState {
  const steps = [{ verb: 'Read', target: 'src/auth/user.ts', done: true }, { verb: 'Search', target: 'parseUser', done: true }, { verb: 'Read', target: 'src/core/parse.ts', done: false }].slice(0, count);
  return { ...claudeIdle, claude: { text: 'Claude · Answering', running: true, retry: false }, threads: claudeIdle.threads.map((thread) => thread.path === path && !thread.resolved ? { ...thread, working: 'Answering', progress: { startedAt: now - 5_000, steps } } : thread) };
}

/** Claude idle with a code review to start, then working on a thread, then running the review. */
// The extension's own status texts, which start with "Claude".
const claudeIdle: OverviewState = { ...pullRequest, claude: { text: 'Claude idle', running: false, retry: false }, review: { running: false, picked: ['correctness'] } };
const claudeWorking: OverviewState = { ...working, claude: { ...working.claude, text: 'Claude · Reading src/api/client.ts' }, review: { running: false, picked: ['correctness'] } };
/** The PR with a question about the whole PR too, newest of its messages. */
const withWholePullRequestQuestion: OverviewState = { ...claudeIdle, threads: [...claudeIdle.threads, {
  id: '55555555-5555-5555-5555-555555555555', location: 'Conversation', text: 'Why a new cache here?', status: 'Waiting', path: '', side: 'new', startLine: 1, endLine: 1, scope: 'pullRequest', resolved: false,
  messages: [{ author: 'human', html: '<p>Why a new cache here?</p>', createdAt: ago(1), intent: 'ask' }],
}] };
const claudeReviewing: OverviewState = { ...pullRequest, review: { running: true, picked: ['correctness'], live: {
  reviewers: ['correctness'], stage: 'candidates', startedAt: now - 40_000, orchestrator: [{ verb: 'Read', target: 'src/auth/user.ts', done: true }],
  lanes: [{ reviewer: 'correctness', phase: 'candidates', startedAt: now - 30_000, steps: [{ verb: 'Grep', target: 'parseUser', done: false }] }],
} } };

/** A stopped review in the panel: two reviewers handed back, four never started. */
const reviewStopped: OverviewState = { ...claudeIdle, review: { running: false, picked: [...reviewers], error: 'Stopped.', live: {
  reviewers: [...reviewers], stage: 'select', startedAt: now - 125_000, endedAt: now - 3_000, orchestrator: [{ verb: 'Read', target: 'src/auth/user.ts', done: true }],
  lanes: [
    { reviewer: 'correctness', phase: 'candidates', startedAt: now - 110_000, endedAt: now - 40_000, steps: [], items: [{ title: 'parseUser returns null for an empty name', severity: 'medium' }, { title: 'Retry loop never backs off', severity: 'low' }] },
    { reviewer: 'security', phase: 'candidates', startedAt: now - 110_000, endedAt: now - 50_000, steps: [], items: [] },
  ],
} } };

/** The local review page: uncommitted changes, no GitHub. */
export const local: OverviewState = {
  localMode: true, features: githubFeatures, title: 'Local changes', author: '', headBranch: 'feat/parser', baseBranch: 'HEAD', url: '',
  viewed: [], read: [], claude: { text: 'Idle', running: false, retry: false },
  threads: [thread('44444444-4444-4444-4444-444444444444', 'src/auth/user.ts', 7, 'Null check in parseUser', 3)],
  analysis: { running: false, stale: false },
};

const kw = (text: string): string => `<span class="hljs-keyword">${text}</span>`;
const fn = (text: string): string => `<span class="hljs-title function_">${text}</span>`;
const num = (text: string): string => `<span class="hljs-number">${text}</span>`;
const retryFile: FileDiff = {
  path: 'src/retry.ts', change: 'modified', binary: false, additions: 6, deletions: 1,
  hunks: [{ header: '@@ -8,8 +8,13 @@', lines: [
    { kind: 'context', oldLine: 8, newLine: 8, html: `${kw('export')} ${kw('async')} ${kw('function')} ${fn('withRetry')}(operation, attempts) {` },
    { kind: 'add', newLine: 9, html: `  ${kw('const')} timeout = ${num('5000')};` },
    { kind: 'context', oldLine: 9, newLine: 10, html: `  ${kw('for')} (${kw('let')} i = ${num('0')}; i &lt; attempts; i++) {` },
    { kind: 'del', oldLine: 10, html: `    ${kw('return')} ${kw('await')} ${fn('operation')}();` },
    { kind: 'add', newLine: 11, html: `    ${kw('try')} {` },
    { kind: 'add', newLine: 12, html: `      ${kw('return')} ${kw('await')} ${fn('withTimeout')}(${fn('operation')}(), timeout);` },
    { kind: 'add', newLine: 13, html: `    } ${kw('catch')} (error) {` },
    { kind: 'add', newLine: 14, html: `      ${kw('if')} (!(error ${kw('instanceof')} TimeoutError)) ${kw('throw')} error;` },
    { kind: 'add', newLine: 15, html: '    }' },
    { kind: 'context', oldLine: 11, newLine: 16, html: `    ${kw('await')} ${fn('sleep')}(${num('1000')});` },
    { kind: 'context', oldLine: 12, newLine: 17, html: '  }' },
    { kind: 'context', oldLine: 13, newLine: 18, html: `  ${kw('throw')} ${kw('new')} ${fn('RetryError')}(attempts);` },
    { kind: 'context', oldLine: 14, newLine: 19, html: '}' },
  ] }],
};

/** The README's "How it works" picture: an answered Ask, an Implement in progress and a new comment, on one local file. */
export const readme: OverviewState = {
  ...local, headBranch: 'feat/retry-timeout',
  claude: { text: 'Feedback on', running: true, retry: false, link: { delivering: true, terminal: true } },
  threads: [
    { id: '66666666-6666-6666-6666-666666666666', location: 'src/retry.ts:9', text: 'Read the timeout from settings, not a constant.', status: 'Working',
      path: 'src/retry.ts', side: 'new', startLine: 9, endLine: 9, resolved: false, title: 'Timeout from settings', working: 'Editing',
      progress: { startedAt: now - 48_000, steps: [
        { verb: 'Read', target: 'src/settings.ts', detail: 'Read 64 lines', done: true },
        { verb: 'Edit', target: 'src/retry.ts', done: true },
        { verb: 'Bash', target: 'npm test -- retry', done: false },
      ] },
      messages: [{ author: 'human', html: '<p>Read the timeout from settings, not a constant.</p>', createdAt: ago(1), intent: 'implement' }] },
    { id: '77777777-7777-7777-7777-777777777777', location: 'src/retry.ts:12-14', text: 'Does a timeout use up an attempt?', status: 'Answered',
      path: 'src/retry.ts', side: 'new', startLine: 12, endLine: 14, resolved: false, title: 'Timeout per attempt',
      messages: [
        { author: 'human', html: '<p>Does a timeout use up an attempt?</p>', createdAt: ago(4), intent: 'ask' },
        { author: 'claude', html: '<p>Yes. The <code>catch</code> swallows a <code>TimeoutError</code>, so the loop counts it as a failed attempt. <code>npm test -- retry</code> passes, 12 tests.</p>', createdAt: ago(3) },
      ] },
  ],
};

/** Claude's Diff pair on a reading, an editing and a thinking step, beside a comment that waits with nothing to pick it up. */
const companionThread = (id: string, line: number, title: string, working: string, steps?: AgentStep[]): OverviewState['threads'][number] => ({
  id, location: `src/retry.ts:${line}`, text: title, status: working, path: 'src/retry.ts', side: 'new', startLine: line, endLine: line, resolved: false, title, working,
  ...steps === undefined ? {} : { progress: { startedAt: now - 12_000, steps } },
  messages: [{ author: 'human', html: `<p>${title}</p>`, createdAt: ago(1), intent: 'implement' }],
});
// A PR page, not the local one: render.mjs only sets the theme's body class on a body without a class.
const companion: OverviewState = {
  ...pullRequest, claude: { text: 'Claude idle', running: false, retry: false },
  threads: [
    companionThread('a1111111-1111-1111-1111-111111111111', 9, 'Read the timeout from settings.', 'Working', [{ verb: 'Read', target: 'src/settings.ts', done: false }]),
    companionThread('a2222222-2222-2222-2222-222222222222', 12, 'Wrap the call in withTimeout.', 'Editing', [{ verb: 'Read', target: 'src/retry.ts', done: true }, { verb: 'Edit', target: 'src/retry.ts', done: false }]),
    companionThread('a3333333-3333-3333-3333-333333333333', 14, 'Rethrow anything but a timeout.', 'Working', [{ verb: 'Bash', target: 'npm test -- retry', done: false }]),
    companionThread('a4444444-4444-4444-4444-444444444444', 16, 'Keep the fixed delay.', 'Waiting for Claude'),
  ],
};

const statusHtml = '<!doctype html>\n<html><head><title>Status</title></head>\n<body>\n<h1>Retry status</h1>\n<p>The client retries failed requests.</p>\n<h2>Settings</h2>\n<p>Four attempts.</p>\n</body></html>\n';
// What htmlPreview makes of statusHtml; it is async and this bundle cannot await at load.
const statusPreview = '<!DOCTYPE html><html><head><!--lr-frame-fixture--><title data-lr-lines="2-2">Status</title></head>\n<body>\n<h1 data-lr-lines="4-4">Retry status</h1>\n<p data-lr-lines="5-5">The client retries failed requests.</p>\n<h2 data-lr-lines="6-6">Settings</h2>\n<p data-lr-lines="7-7">Four attempts.</p>\n\n</body></html>';
const statusFile: FileDiff = { path: 'docs/status.html', change: 'added', binary: false, additions: 8, deletions: 0,
  hunks: [{ header: '@@ -0,0 +1,8 @@', lines: lines(1, 8, 'add', (n) => statusHtml.split('\n')[n - 1] ?? '') }] };
const htmlThread = (id: string, line: number, title: string): OverviewState['threads'][number] => ({
  id, location: `docs/status.html:${line}`, text: title, status: 'Answered', path: statusFile.path, side: 'new', startLine: line, endLine: line, resolved: false, title,
  messages: [{ author: 'human', html: `<p>${title}</p>`, createdAt: ago(2), intent: 'ask' }],
});
const answer = (minutes: number): OverviewState['threads'][number]['messages'][number] => ({ author: 'claude', createdAt: ago(minutes),
  html: '<p>It waits 200 ms, then doubles the wait each time.</p><ul><li>Four attempts take about 3.2 s before throwing.</li><li>Line 17 omits the jitter that <code>README.md</code> mentions.</li></ul>' });
const longThread = htmlThread('h1111111-1111-1111-1111-111111111111', 5, 'Explain the retries');
const htmlThreads: OverviewState = { ...local, threads: [{ ...longThread, messages: [...longThread.messages, answer(8), answer(6), answer(4), answer(2)] },
  htmlThread('h2222222-2222-2222-2222-222222222222', 6, 'Rename the heading')] };
const filesMessage: ExtensionMessage = { files, selection: { range: { kind: 'all' }, whitespace: false }, atHead: true };
const { conversation: _conversation, ...withoutConversation } = pullRequest;
const { details: _details, github: _github, ...withoutDetails } = withoutConversation;
const { reviewed: _reviewed, ...withoutReviewed } = pullRequest;
const listPending: OverviewState = { ...withoutReviewed, reviewedPending: true };
const { linked: _linked, ...withoutLinked } = pullRequest;
const withoutGuide: OverviewState = { ...pullRequest, analysis: { running: false, stale: false } };
const noteId = '55555555-5555-5555-5555-555555555555';
const withChapterTalk: OverviewState = {
  ...pullRequest,
  threads: [...pullRequest.threads, {
    id: noteId, location: 'src/auth/user.ts:5', text: 'Returns null for empty input instead of throwing.', status: 'Answered', origin: 'analysis',
    path: 'src/auth/user.ts', side: 'new', startLine: 5, endLine: 7, resolved: false,
    messages: [
      { author: 'claude', html: '<p>Returns null for empty input instead of throwing.</p>', createdAt: ago(60) },
      { author: 'human', html: '<p>Why null and not an error?</p>', createdAt: ago(9), intent: 'ask' },
      { author: 'claude', html: '<p>Callers already branch on a missing user, so null fits.</p>', createdAt: ago(8), model: 'claude-opus-5-5' },
    ],
  }],
  analysis: { ...pullRequest.analysis, result: { ...pullRequest.analysis.result!, groups: pullRequest.analysis.result!.groups.map((group) => ({
    ...group, steps: group.steps.map((step, index) => index === 0 ? { ...step, threadId: noteId } : step),
  })) } },
};
const opening = openingOverviewState({
  number: pullRequest.number ?? 1, title: pullRequest.heading ?? '', url: pullRequest.url, author: pullRequest.author, draft: false,
  headBranch: pullRequest.headBranch, baseBranch: pullRequest.baseBranch, ...pullRequest.changes === undefined ? {} : { changes: pullRequest.changes },
}, githubFeatures);
const syncUndoText = 'Claude merged your edits to src/api/client.ts with GitHub\'s 2 new commits.';
const syncQuestionHtml = '<p>GitHub\'s new commit renames <code>retryDelay</code> to <code>backoff</code> in <code>src/api/client.ts</code>, and your edit changes the same line to <code>retryDelay * 2</code>. Should the doubled delay apply to <code>backoff</code>, or keep GitHub\'s value?</p>';
const scene = (state: OverviewState, steps: readonly Step[], extra: Partial<Scene> = {}): Scene => ({ state, messages: [{ state }, filesMessage], steps, ...extra });
const uncolored = files.map((each) => ({ ...each, hunks: each.hunks.map((hunk) => ({ ...hunk, lines: hunk.lines.map((line) => ({ ...line, html: line.html.replace(/<[^>]*>/gu, '') })) })) }));

/** The demo PR's long title, long branch and Claude's unseen answers: the header must not squash, wrap or clip at any width. */
const longHeader: OverviewState = {
  ...pullRequest, heading: 'feat(export): stream notes as newline-delimited JSON', headBranch: 'feature/streaming-export',
  changes: { additions: 125, deletions: 20, files: files.length },
  details: { ...pullRequest.details!, title: 'feat(export): stream notes as newline-delimited JSON', checks: [{ name: 'e2e', state: 'failure' }] },
};
/** On one row from 900 px, the byline, facts and toolbar must not overlap; below, the facts hide and at 760 px the byline wraps to its own row. */
const rowChecks = (width: number): Step[] => width > 900 ? [{ after: ['#facts', '#byline'] }, { after: ['#head .toolbar', '#facts'] }] : width > 760 ? [{ after: ['#head .toolbar', '#byline'] }] : [{ below: ['#byline', '#title'] }, { next: ['#byline .base-ref .ref', '#byline .ref', 40] }];
/** Hover icons sit beside their chip, never over text or each other: the number's copy icon on its left, a branch's on its right (over the arrow), the base pencil after that, and the title pencil before the byline. */
const hoverChecks = (width: number): Step[] => [
  { hover: '#number .ref' }, { after: ['#number .ref', '#number .copy'] }, { inside: ['#number .copy', 'body'] }, { css: ['#number .copy', '', 'opacity', '1'] }, { shot: `header-hover-number-${width}.png` },
  { hover: '#byline .ref:first-child' }, { after: ['#byline .ref:first-child .copy', '#byline .ref:first-child'] }, { after: ['#byline .base-ref .ref', '#byline .ref:first-child .copy'] }, { css: ['#byline .to', '', 'opacity', '0'] },
  { hover: '#byline .base-ref .ref' }, { after: ['#byline .base-ref .ref .copy', '#byline .base-ref .ref'] }, { after: ['#change-base', '#byline .base-ref .ref .copy'] }, { css: ['#change-base', '', 'opacity', '1'] },
  ...width > 900 ? [{ after: ['#facts', '#change-base'] } as Step] : width > 760 ? [{ after: ['#head .toolbar', '#change-base'] } as Step] : [],
  { shot: `header-hover-branch-${width}.png` },
  { hover: '#title' }, { after: ['#edit-title', '#title'] }, { after: ['#head .toolbar', '#edit-title'] }, { css: ['#edit-title', '', 'opacity', '1'] }, ...width > 760 ? [{ after: ['#byline', '#edit-title'] } as Step] : [],
  { shot: `header-hover-title-${width}.png` },
  { hover: '#byline .base-ref .ref' }, { noScroll: true }, { click: '#change-base', expect: '.base-menu' }, { inside: ['.base-menu', 'body'] }, { shot: `header-menu-base-${width}.png` }, { press: 'Escape' },
  // Escape gives focus back to the pencil that opened the menu.
  { expect: '#change-base:focus-visible' }, { shot: `header-focus-pencil-${width}.png` }, { press: 'Shift+Tab' }, { expect: '#byline .base-ref .ref:focus-visible' }, { css: ['#byline .base-ref .ref .copy', '', 'opacity', '1'] }, { shot: `header-focus-${width}.png` },
];
const headerFits = (width: number): Scene => scene(longHeader, [
  { css: ['#byline', '', 'padding-right', '0px'] }, { tallest: ['#claude-chip', 30] }, { onScreen: '#claude-chip .chip-new' }, { same: ['#claude-chip', '#threads-toggle', 'width'] }, { inside: ['#claude-chip > svg', '#claude-chip'] },
  { tallest: ['#byline', 26] }, ...rowChecks(width), { inside: ['#finish-review', '#finish-review'] }, { tallest: ['#finish-review', 30] },
  { level: ['#title', '#finish-review'] }, { inside: ['#byline .base-ref .ref', '#byline'] }, { after: ['#head .toolbar', '#title'] }, { tallest: ['#push', 30] }, { inside: ['#push', '#push'] }, { shot: `header-long-${width}.png` },
  ...hoverChecks(width),
  { click: '#tab-files', wait: 200 }, { tallest: ['.seg', 30] }, { inside: ['.seg > *', '.seg'] }, { shot: `header-long-${width}-files.png` },
], { width, height: 500 });

/** The merge status button, its menu and the header's Merge: a long list of checks and reviewers, in every state the button tells. */
const checkNames = ['build / unit (ubuntu-latest, node 20)', 'build / unit (windows-latest, node 22)', 'build / integration (macos-14, shard 3 of 4)', 'lint', 'typecheck', 'e2e / chromium', 'e2e / firefox', 'docs preview', 'license scan', 'codeql / analyze (javascript-typescript)', 'bundle size', 'pre-commit.ci', 'dependency review', 'coverage / upload'] as const;
const checksWith = (states: Partial<Record<(typeof checkNames)[number], 'failure' | 'pending' | 'neutral'>>): NonNullable<OverviewState['details']>['checks'] =>
  checkNames.map((name) => ({ name, state: states[name] ?? 'success' }));
const manyReviewers: NonNullable<OverviewState['details']>['reviewers'] = [
  { name: 'alice', state: 'approved' }, { name: 'bob-the-builder-with-a-long-login', state: 'commented' }, { name: 'carol', state: 'requested' },
  { name: 'Core platform team', state: 'requested', team: 'core' }, { name: 'dave', state: 'approved' }, { name: 'eve', state: 'dismissed' },
];
const mergeOf = (merge: Partial<NonNullable<OverviewState['conversation']>['merge']>): NonNullable<OverviewState['conversation']> => ({ ...pullRequest.conversation!, merge: { ...pullRequest.conversation!.merge, ...merge } });
const withMerge = (details: Partial<NonNullable<OverviewState['details']>>, merge: Partial<NonNullable<OverviewState['conversation']>['merge']>): OverviewState => ({ ...longHeader, details: { ...longHeader.details!, ...details }, conversation: mergeOf(merge) });
const failingMerge = withMerge({ checks: checksWith({ 'e2e / chromium': 'failure', 'e2e / firefox': 'failure', 'bundle size': 'pending' }), reviewers: manyReviewers }, { state: 'unstable', reviewDecision: 'required' });
const failingOne = withMerge({ checks: checksWith({ 'e2e / chromium': 'failure' }), reviewers: manyReviewers }, { state: 'unstable', reviewDecision: 'required' });
const blockedMerge = withMerge({ checks: checksWith({}), reviewers: [{ name: 'carol', state: 'requested' }, { name: 'Core platform team', state: 'requested', team: 'core' }] }, { state: 'blocked', reviewDecision: 'required' });
const readyMerge = withMerge({ checks: checksWith({}), reviewers: [{ name: 'alice', state: 'approved' }, { name: 'dave', state: 'approved' }] }, { state: 'clean', reviewDecision: 'approved' });
const readyAsReviewer: OverviewState = { ...readyMerge, details: { ...readyMerge.details!, viewerIsAuthor: false, canEdit: false } };
/** The status button sits in the tabs row without squashing its label, and its menu stays inside the window. */
const statusChecks = (label: string, width: number): Step[] => [
  { expect: '#status-button:visible', text: label }, { tallest: ['#status-button', 30] }, ...width > 1048 ? [{ inside: ['#status-button', '#status-button'] } as Step, { inside: ['#status-button .status-text', '#status-button'] } as Step] : [{ css: ['#status-button .status-text', '', 'clip-path', 'inset(50%)'] } as Step], { below: ['#tabs-row', '#status-button'] },
  { click: '#status-button', expect: '#merge-menu:visible' }, { expect: '#status-button[aria-expanded=true]' }, { inside: ['#merge-menu', 'body'] }, { below: ['#merge-menu', '#status-button'] },
  { tallest: ['#merge', 32] }, { tallest: ['#method', 32] }, { level: ['#method', '#merge'] }, { inside: ['#merge-row', '#merge-menu'] }, { css: ['#merge-menu', '', 'border-top-left-radius', '8px'] },
  { shot: `merge-menu-${label.replaceAll(/\W+/gu, '-').toLowerCase()}-${width}.png` },
];
const mergeMenuScene = (state: OverviewState, label: string, width: number, extra: readonly Step[] = []): Scene => scene(state, [...statusChecks(label, width), ...extra, { press: 'Escape', absent: '#merge-menu:visible' }], { width, height: 760, saved: { view: 'overview' } });
const oneFilled = (filled: '#merge-head' | '#finish-review', other: '#merge-head' | '#finish-review', width: number, shot: string): Step[] => [
  { expect: `${filled}:visible.primary` }, { absent: `${other}.primary` }, { expect: '#head .toolbar button.primary:visible', count: 1 }, { expect: `${other}:visible` },
  { tallest: ['#merge-head', 30] }, { tallest: ['#finish-review', 30] }, { inside: ['#merge-head', '#merge-head'] }, { level: ['#merge-head', '#finish-review'] }, { level: ['#title', '#finish-review'] },
  { after: ['#claude-chip', '#merge-head'] }, { after: ['#finish-review', '#merge-head'] }, { after: ['#head .toolbar', '#title'] }, { shot: `header-${shot}-${width}.png` },
];
const headerMergeScene = (width: number): Scene => scene(readyMerge, [
  ...oneFilled('#merge-head', '#finish-review', width, 'author-ready'),   { click: '#merge-head', expect: '#merge-form:visible' }, { expect: '#merge.primary', text: 'Confirm merge' }, { absent: '#finish-review.primary' }, { inside: ['#merge-menu', 'body'] }, { inside: ['#merge-row', '#merge-menu'] }, { tallest: ['#merge', 32] }, { level: ['#method', '#merge'] }, { shot: `merge-confirm-${width}.png` },
  { click: '#method', expect: '.method-menu' }, { inside: ['.method-menu', 'body'] }, { expect: '.method-menu .picker-row', count: 2 }, { shot: `merge-method-${width}.png` },
  { click: '.method-menu .picker-row:has-text("Create a merge commit")', absent: '.method-menu' }, { expect: '#merge', text: 'Confirm merge' },
  { press: 'Escape' }, { press: 'Escape', absent: '#merge-menu:visible' }, { click: '#merge-head', expect: '#merge-menu:visible' }, { click: '#merge-head', absent: '#merge-menu:visible' },
], { width, height: 700, saved: { view: 'overview' } });
/** A PR that is blocked or failing shows no Merge in the header: Finish review stays the one filled button and merging waits in the status menu. */
const headerNotReadyScene = (width: number): Scene => scene(failingOne, [
  { expect: '#finish-review:visible.primary' }, { absent: '#merge-head:visible' }, { expect: '#head .toolbar button.primary:visible', count: 1 }, { tallest: ['#finish-review', 30] }, { level: ['#title', '#finish-review'] },
  { after: ['#claude-chip', '#finish-review'] }, { after: ['#head .toolbar', '#title'] }, { shot: `header-author-not-ready-${width}.png` },
  { click: '#status-button', expect: '#merge-menu #merge:visible' }, { absent: '#merge-head:visible' }, { press: 'Escape' },
], { width, height: 500, saved: { view: 'overview' } });
const pageMenuScene = (width: number): Scene => scene(readyMerge, [
  { click: '#page-menu-button', expect: '#page-menu #draft', text: 'Convert to draft' }, { expect: '#page-menu #close-pr', text: 'Close pull request' }, { inside: ['#page-menu', 'body'] }, { tallest: ['#page-menu #close-pr', 28] }, { inside: ['#page-menu #close-pr', '#page-menu'] }, { shot: `page-menu-${width}.png` },
  { click: '#close-pr', expect: '.ask-menu', text: 'Close #42 without merging?' }, { inside: ['.ask-menu', 'body'] }, { inside: ['.ask-menu .ask-text', '.ask-menu'] }, { tallest: ['.ask-menu .ask-text', 60] }, { expect: '.ask-menu button.primary', count: 1 }, { shot: `page-menu-close-${width}.png` }, { press: 'Escape', absent: '.ask-menu' },
  { absent: '#state-actions button:has-text("Convert to draft")' }, { absent: '#state-actions button:has-text("Close pull request")' },
], { width, height: 500, saved: { view: 'overview' } });
const widths = [1280, 1100, 900, 760] as const;
/** In a short window the merge menu, with its commit fields out, must stay on screen and scroll inside itself. */
const shortWindowScene = (width: number): Scene => scene(readyMerge, [
  { click: '#merge-head', expect: '#merge-form:visible' }, { onScreen: '#merge-menu' }, { css: ['#merge-menu', '', 'overflow-y', 'auto'] }, { scrollTo: '#merge-menu #merge-row' }, { shot: `merge-menu-short-${width}.png` },
  { press: 'Escape', absent: '#merge-menu:visible' },
], { width, height: 480, saved: { view: 'overview' } });
const mergeScenes: Record<string, Scene> = Object.fromEntries(widths.flatMap((width) => [
  [`merge-menu-failing-${width}`, mergeMenuScene(failingMerge, '2 checks failing', width, [{ absent: '#merge-head:visible' }, { expect: '#finish-review.primary' }, { expect: '#merge-menu #checks.more' }, { scrollTo: '#merge-menu #checks li:last-child', wait: 400 }, { absent: '#merge-menu #checks.more' }, { expect: '#merge-menu #checks li', count: 14 }, { tallest: ['#merge-menu #checks', 180] }, { expect: '#merge-summary.bad', text: 'a review is required' }, { expect: '#merge-menu #checks li:first-child .bad' }])],
  [`merge-menu-blocked-${width}`, mergeMenuScene(blockedMerge, 'Review required', width, [{ expect: '#merge-summary.bad', text: 'A review is required.' }, { absent: '#merge-head:visible' }, { expect: '#finish-review.primary' }, { absent: '#merge-menu #merge-status li:has-text("Review required")' }])],
  [`merge-menu-ready-${width}`, mergeMenuScene(readyMerge, 'Approved', width, [{ expect: '#merge-summary.ok', text: 'Ready to merge' }, { absent: '#merge-status li:has-text("Approved")' }, { expect: '#reviews-count', text: '2 of 2 approved' }])],
  [`header-merge-${width}`, headerMergeScene(width)],
  [`header-merge-not-ready-${width}`, headerNotReadyScene(width)],
  [`header-page-menu-${width}`, pageMenuScene(width)],
  [`merge-menu-short-${width}`, shortWindowScene(width)],
]));
const mergeCheckScenes: Record<string, Scene> = {
  'merge-status-states': scene(pullRequest, [
    { expect: '#status-button', text: 'Pre-commit failing' }, { expect: '#status-button[data-tone=bad]' }, { expect: '#status-button[title="Pre-commit is failing. Approved by alice"]' },
    { absent: '#merge-head:visible' }, { send: { state: failingMerge }, expect: '#status-button', text: '2 checks failing' }, { absent: '#merge-head:visible' },
    { send: { state: failingOne }, expect: '#status-button', text: 'e2e / chromium failing' },
    { send: { state: withMerge({ checks: checksWith({}), reviewers: [{ name: 'bob', state: 'changes' }] }, { state: 'unstable' }) }, expect: '#status-button[data-tone=bad]', text: 'Changes requested' },
    { send: { state: withMerge({ checks: checksWith({}), mergeable: 'no' }, { state: 'dirty' }) }, expect: '#status-button[data-tone=bad]', text: 'Conflicts' },
    { send: { state: blockedMerge }, expect: '#status-button[data-tone=wait]', text: 'Review required' },
    { send: { state: withMerge({ checks: checksWith({ lint: 'pending' }), reviewers: [] }, { state: 'unstable' }) }, expect: '#status-button[data-tone=wait]', text: 'Checks running' },
    { send: { state: readyMerge }, expect: '#status-button[data-tone=ok]', text: 'Approved' }, { expect: '#merge-head:visible.primary' },
    { send: { state: blockedMerge }, absent: '#merge-head:visible' }, { send: { state: readyMerge }, expect: '#merge-head:visible' },
    { send: { state: withMerge({ checks: checksWith({}), reviewers: [] }, { state: 'clean' }) }, expect: '#status-button[data-tone=ok]', text: 'Ready to merge' },
    { send: { state: withMerge({ draft: true }, {}) }, expect: '#status-button', text: 'Draft' }, { absent: '#merge-head:visible' },
    { send: { state: withMerge({ open: false, merged: true }, {}) }, expect: '#status-button[data-tone=merged]', text: 'Merged' }, { absent: '#merge-head:visible' }, { absent: '#bar-review:visible' },
    { click: '#status-button', expect: '#state-actions button:has-text("Revert")' },
    { send: { state: withMerge({ open: false, merged: false }, {}) }, expect: '#status-button', text: 'Closed' },
    { absent: '#pr-state' }, { absent: '#check-status' }, { absent: '#verdict' },
  ], { saved: { view: 'overview' } }),
  'merge-reviewer-header': scene(readyAsReviewer, [{ absent: '#merge-head:visible' }, { expect: '#finish-review.primary:visible' }, { expect: '#head .toolbar button.primary:visible', count: 1 }, { expect: '#status-button', text: 'Approved' }], { saved: { view: 'overview' } }),
  'merge-in-menu': scene(readyMerge, [
    { absent: '#merge-menu:visible' }, { absent: '#panel-overview #merge:visible' }, { absent: '#panel-overview .rail #merge-row' }, { expect: '#status-anchor #merge-menu #merge-row' },
    { click: '#status-button', expect: '#merge-menu:visible' }, { absent: '#merge-form:visible' }, { click: '#merge', expect: '#merge-form:visible' }, { expect: '#merge', text: 'Confirm merge' },
    { click: '#merge-cancel', absent: '#merge-form:visible' }, { expect: '#merge', text: 'Merge' }, { click: '#tab-files', absent: '#merge-menu:visible' },
  ], { saved: { view: 'overview' } }),
};

/** The Conversation tab of a large PR: long title and branch, many checks and reviewers, a long description, reactions, and a review with a long list of comments on long paths. */
const reviewTargets: readonly [string, number, string][] = [
  ['src/service/classification/hierarchical_taxonomy_classifier_with_fallback.py', 112, 'This swallows every ValueError from the upstream client. Please re-raise with the original traceback.'],
  ['src/service/classification/hierarchical_taxonomy_classifier_with_fallback.py', 240, 'Name this threshold; 0.35 appears in three places.'],
  ['src/auth/user.ts', 7, 'Is this null check needed here?'],
  ['src/api/client.ts', 8, 'Cap the retries at three so a dead server does not hang the client, and log the last error.'],
  ['src/export/new_streaming_writer.ts', 31, 'Flush before closing, otherwise the last batch can be lost.'],
  ['src/legacy/removed_helper.ts', 1, 'Nobody imports this any more, so deleting it is right.'],
  ['src/export/renamed_writer.ts', 18, 'The rename keeps the old option name. Intended?'],
  ['docs/README.md', 54, 'Add the new flag to the table.'],
  ['packages/platform/telemetry/instrumentation/opentelemetry_exporter_configuration_builder.ts', 903, 'Long file, long name, one nit: prefer a const here.'],
];
const reviewThreads: NonNullable<OverviewState['github']> = reviewTargets.map(([path, line, body], index) => ({
  id: `rg${index}`, location: `${path}:${line}`, text: body, status: 'Open', url: '', path, side: 'new', startLine: line, endLine: line, outdated: false, resolved: false, pending: false,
  messages: [{ id: `rm${index}`, author: 'alice', avatarUrl: '', pending: false, html: `<p>${body}</p>`, body, canDelete: false, canEdit: false, canHide: false, canReact: true, edited: false, reactions: [], createdAt: ago(100 - index) }],
}));
const proseHtml = '<p>Streams notes as newline-delimited JSON so a large export no longer builds the whole file in memory. It reads the store in batches and waits for the disk between them.</p><ul><li><code>store.exportTo(file)</code> streams notes in batches and waits for the disk between them.</li><li>The v1 importer is now <code>migrateNotes</code> and tags what it imports.</li><li>Docs and release notes cover the new export, including the <code>--batch-size</code> flag and its limits on very large stores.</li></ul><p>Closes #118.</p>';
const reaction = (content: 'THUMBS_UP' | 'HEART' | 'EYES', count: number, viewerReacted = false): { content: typeof content; count: number; viewerReacted: boolean } => ({ content, count, viewerReacted });
const talk = (id: string, author: string, minutes: number, bodyHtml: string, reactions: readonly ReturnType<typeof reaction>[] = []): NonNullable<OverviewState['conversation']>['timeline'][number] => ({
  kind: 'comment', id, author, avatarUrl: '', createdAt: ago(minutes), bodyHtml, body: bodyHtml.replaceAll(/<[^>]*>/gu, ''), canEdit: false, canDelete: false, canHide: false, canReact: true, edited: false, reactions,
});
const conversationState: OverviewState = {
  ...failingMerge, github: reviewThreads, details: { ...failingMerge.details!, bodyHtml: proseHtml, labels: [{ name: 'enhancement', color: 'a2eeef' }, { name: 'needs-review', color: 'fbca04' }], assignees: ['octo', 'carol'], milestone: { number: 7, title: '2.4 streaming release' } },
  conversation: {
    ...failingMerge.conversation!, description: { id: 'd1', reactions: [reaction('THUMBS_UP', 2)], canReact: true },
    timeline: [
      { kind: 'commit', id: 'c1', oid: 'a'.repeat(40), headline: 'feat(export): stream notes in batches', message: '', author: 'octo', avatarUrl: '', createdAt: ago(300), checks: 'success' },
      { kind: 'commit', id: 'c2', oid: 'b'.repeat(40), headline: 'refactor(notes): rename the v1 importer to migrateNotes and tag what it imports', message: '', author: 'octo', avatarUrl: '', createdAt: ago(290), checks: 'failure' },
      talk('k1', 'carol', 200, '<p>Looks good overall. One question: does the batch size follow the disk speed, or is it fixed?</p><p>I would like to see it measured on a large store before this goes in.</p>', [reaction('THUMBS_UP', 3), reaction('HEART', 1, true)]),
      { kind: 'review', id: 'r1', author: 'alice', avatarUrl: '', createdAt: ago(100), bodyHtml: '<p>A few things before this can go in.</p>', body: 'A few things before this can go in.', state: 'changes', comments: reviewThreads.map((thread) => thread.messages[0]!.id),
        canEdit: false, canDelete: false, canHide: false, canReact: true, edited: false, reactions: [] },
      { kind: 'event', id: 'e1', actor: 'octo', avatarUrl: '', createdAt: ago(60), text: 'force-pushed the feature/streaming-export branch' },
      talk('k2', 'octo', 30, '<p>Thanks, fixed all of them except the threshold name, see the new commit.</p>'),
      { kind: 'event', id: 'e2', actor: 'octo', avatarUrl: '', createdAt: ago(20), text: 'added the docs label' },
      { kind: 'review', id: 'r2', author: 'alice', avatarUrl: '', createdAt: ago(10), bodyHtml: '<p>Approved. The rename and the docs read well.</p>', body: 'Approved. The rename and the docs read well.', state: 'approved', comments: [],
        canEdit: false, canDelete: false, canHide: false, canReact: true, edited: false, reactions: [] },
    ],
  },
};
const timelineComment = '#comment-k1';
/** One card per comment, no card for an event, and one size per level: name line, text, nested 12 px. */
const timelineChecks: Step[] = [
  { expect: '#timeline .timeline-item.comment', count: 4 }, { expect: '#timeline .timeline-item.event', count: 2 }, { expect: '#timeline .timeline-item.commits', count: 1 },
  { css: ['#timeline .timeline-item.comment', '', 'border-top-style', 'solid'] }, { css: ['#timeline .timeline-item.comment', '', 'border-top-width', '1px'] }, { differs: ['#timeline .timeline-item.comment', '#timeline .timeline-item.event', 'background-color'] },
  { css: ['#timeline .timeline-item.event', '', 'border-top-style', 'none'] }, { css: ['#timeline .timeline-item.event', '', 'background-color', 'rgba(0, 0, 0, 0)'] }, { css: ['#timeline .timeline-item.commits', '', 'border-top-style', 'none'] }, { css: ['#timeline .timeline-item.commits', '', 'background-color', 'rgba(0, 0, 0, 0)'] },
  { expect: '#timeline .timeline-item.comment > .msg', count: 4 }, { absent: '#timeline .timeline-item.comment .timeline-item' }, { absent: '#timeline .timeline-item.event .msg-text' },
  { expect: '#timeline .timeline-item.event .msg-head > .avatar' }, { expect: '#timeline .timeline-item.commits .msg-head > .avatar' }, { expect: '#timeline .timeline-item.event .msg-meta', text: ' · ' }, { expect: '#timeline .timeline-item.commits .msg-meta', text: 'added 2 commits · ' },
  { same: ['#timeline .timeline-item.event .msg-name', '#timeline .timeline-item.comment .msg-name', 'font-size'] }, { same: ['#timeline .timeline-item.event .msg-meta', '#timeline .timeline-item.comment .msg-meta', 'font-size'] }, { same: ['#timeline .timeline-item.event .msg-meta', '#timeline .timeline-item.comment .msg-meta', 'color'] }, { same: ['#timeline .timeline-item.commits .msg-name', '#timeline .timeline-item.comment .msg-name', 'font-weight'] },
  { differs: ['#timeline .timeline-item.comment .msg-meta', '#timeline .timeline-item.comment .msg-text', 'font-size'] }, { differs: ['#timeline .timeline-item.comment .msg-meta', '#timeline .timeline-item.comment .msg-text', 'color'] },
  { same: ['#timeline .commit-row', '#timeline .review-comments .card-thread', 'font-size'] }, { css: ['#timeline .commit-row', '', 'font-size', '12px'] }, { css: ['#timeline .commit-row .ref', '', 'background-color', 'rgba(0, 0, 0, 0)'] }, { css: ['#timeline .commit-row .ref', '', 'font-family', '"SF Mono", SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace'] },
  { expect: '#timeline .timeline-item.comment > .review-comments .card-thread', count: 9 }, { css: ['#timeline .review-comments', '', 'border-top-style', 'solid'] }, { css: ['#timeline .review-comments .card-thread', '', 'font-size', '12px'] }, { css: ['#timeline .review-comments .card-thread', '', 'background-color', 'rgba(0, 0, 0, 0)'] },
  { after: ['#timeline .review-comments .card-thread .where', '#timeline .timeline-item.comment .avatar'] },
];
const conversationChecks = (width: number): Step[] => [
  { expect: '#tab-conversation[aria-selected=true]' }, { expect: '#panel-overview .main-col > section#conversation #timeline' },
  { absent: '#panel-overview .card' }, { absent: '#threads' }, { absent: '#threads-title' }, { absent: '.rail #merge-box' }, { absent: '.rail #merge' },
  { css: ['#conversation', '', 'border-top-width', '0px'] }, { css: ['.desc', '', 'border-top-width', '0px'] }, { css: ['.rail', '', 'border-top-width', '0px'] }, { css: ['.rail section', '', 'border-top-width', '0px'] },
  { expect: '.review-comments .card-thread', count: 9 }, { css: ['.review-comments .card-thread', '', 'border-left-width', '0px'] }, { tallest: ['.review-comments .card-thread', 26] }, { inside: ['.review-comments .card-thread .where', '.review-comments .card-thread'] },
  ...timelineChecks,
  { expect: `${timelineComment} .reaction[aria-pressed]`, count: 2 }, { absent: '.timeline-item .reaction.add' }, { css: [`${timelineComment} .msg-tools`, '', 'opacity', '0'] },
  { css: ['.desc .hover-tools', '', 'opacity', '0'] }, { expect: '#description-reactions .reaction', count: 1 }, { hover: '.desc #body' }, { css: ['.desc .hover-tools', '', 'opacity', '1'] }, { expect: '#description-react .add-reaction' }, { hover: '#tabs-row .gap' }, { css: ['.desc .hover-tools', '', 'opacity', '0'] }, { focus: '#edit-body' }, { css: ['.desc .hover-tools', '', 'opacity', '1'] }, { focus: '#tab-conversation' }, { css: ['.desc .hover-tools', '', 'opacity', '0'] },
  { tallest: ['#reviewers li:nth-child(2)', 30] }, { inside: ['#reviewers li:nth-child(2) .muted', '#reviewers li:nth-child(2)'] },
  { absent: '#details-box > summary' }, { expect: '#details-box #assignees:visible', text: 'octo' }, { css: ['.rail h3', '', 'text-transform', 'none'] },
  ...width > 760 ? [{ after: ['.rail', '.main-col'] } as Step] : [{ below: ['.rail', '#conversation'] } as Step],
  { absent: '.field-tabs' }, { absent: '#conversation-form .seg' }, { expect: '#conversation-form .field-preview', text: 'Preview' }, { tallest: ['#conversation-form .field-preview', 26] }, { flush: ['#conversation-form .field-preview', '#conversation-form textarea', 12] }, { inside: ['#conversation-form .field-preview', '#conversation-form .field'] },
  { noScroll: true }, { scroll: 0, shot: `conversation-${width}.png`, full: true },
  { scrollTo: '.review-comments', shot: `conversation-review-${width}.png` },
  { center: timelineComment }, { hover: `${timelineComment} .msg-main` }, { css: [`${timelineComment} .msg-tools`, '', 'opacity', '1'] }, { expect: `${timelineComment} .add-reaction` }, { tallest: [`${timelineComment} .add-reaction`, 26] }, { shot: `conversation-hover-${width}.png` },
  { click: `${timelineComment} .add-reaction`, expect: `${timelineComment} .emoji-pop` }, { inside: [`${timelineComment} .emoji-pop`, 'body'] }, { tallest: [`${timelineComment} .emoji-pop`, 40] }, { shot: `conversation-emoji-${width}.png` },
  { click: `${timelineComment} .add-reaction`, absent: `${timelineComment} .emoji-pop` },
  { center: '#comment-k2' }, { focus: `#comment-k2 .msg-tools button` }, { css: ['#comment-k2 .msg-tools', '', 'opacity', '1'] }, { shot: `conversation-focus-${width}.png` },
  { expect: '#details-box #labels .label', count: 2 }, { scrollTo: '.rail', shot: `conversation-details-${width}.png` },
  { scrollTo: '#tabs-row', shot: `conversation-rail-${width}.png` },
  { scrollTo: '#conversation-form' }, { fill: ['#conversation-form textarea', 'Looks **good** to me'], shot: `conversation-comment-${width}.png` },
  { press: 'ControlOrMeta+Shift+V', expect: '#conversation-form .md-preview' }, { expect: '#conversation-form .field-preview[aria-pressed=true]' }, { absent: '#conversation-form textarea' }, { shot: `conversation-preview-${width}.png` },
  { press: 'ControlOrMeta+Shift+V', expect: '#conversation-form textarea' }, { value: ['#conversation-form textarea', 'Looks **good** to me'] }, { absent: '#conversation-form .md-preview' },
  { click: '#conversation-form .field-preview', expect: '#conversation-form .md-preview' }, { click: '#conversation-form .field-preview', absent: '#conversation-form .md-preview' },
  // Asking the agent about a comment: the field takes focus, Escape drops it, Cmd+Enter sends.
  // Agent actions off the green buttons keep the agent's color on their plain icon.
  { center: timelineComment }, { hover: `${timelineComment} .msg-main`, same: [`${timelineComment} button[aria-label="Ask the agent about this comment"] svg`, '#claude-chip > svg:first-child', 'color'] }, { click: `${timelineComment} button[aria-label="Ask the agent about this comment"]`, expect: '.thread.draft textarea:focus' },
  { press: 'Escape', absent: '.thread.draft' },
  { hover: `${timelineComment} .msg-main` }, { click: `${timelineComment} button[aria-label="Ask the agent about this comment"]`, expect: '.thread.draft textarea:focus' },
  { fill: ['.thread.draft textarea', 'Is the batch size fixed?'] }, { press: 'ControlOrMeta+Enter', expect: '.thread.draft button.agent:has-text("Sending")' },
];
const conversationScene = (width: number): Scene => scene(conversationState, conversationChecks(width), { width, height: 900, saved: { view: 'overview' } });
const conversationScenes: Record<string, Scene> = Object.fromEntries(widths.map((width) => [`conversation-${width}`, conversationScene(width)]));

/** The Files tab of a large PR: a long path, big counts, added, deleted and renamed files, a Markdown file, long thread titles, a GitHub thread and a resolved one. */
const longPath = 'src/service/classification/hierarchical_taxonomy_classifier_with_fallback.py';
const longTitle = 'Why does the fallback taxonomy swallow every ValueError from the upstream client instead of surfacing the original traceback to the caller?';
const sized = (path: string, change: FileDiff['change'], additions: number, deletions: number, extra: Partial<FileDiff> = {}): FileDiff => ({ ...file(path), change, additions, deletions, ...extra });
const filesTabFiles: FileDiff[] = [
  sized(longPath, 'modified', 1234, 112), file('src/auth/user.ts'), file('src/api/client.ts'), sized('src/export/new_streaming_writer.ts', 'added', 88, 0),
  sized('src/legacy/removed_helper.ts', 'deleted', 0, 40), sized('src/export/renamed_writer.ts', 'renamed', 3, 1, { oldPath: 'src/export/old_writer.ts' }), sized('docs/README.md', 'modified', 12, 3),
];
const lastWordHuman = (each: OverviewState['threads'][number]): OverviewState['threads'][number] => {
  const { newAnswer: _newAnswer, ...rest } = each;
  return { ...rest, status: 'Open', messages: each.messages.slice(0, 1) };
};
const filesTabState: OverviewState = {
  ...pullRequest, heading: 'feat(export): stream notes as newline-delimited JSON', headBranch: 'feature/streaming-export',
  changes: { additions: 1334, deletions: 155, files: filesTabFiles.length }, reviewed: { done: 1, total: filesTabFiles.length }, viewed: ['docs/README.md'],
  threads: [
    { ...thread('aaaaaaaa-1111-1111-1111-111111111111', longPath, 8, longTitle, 3), messages: [
      { author: 'human', html: '<p>' + longTitle + '</p>', createdAt: ago(9), intent: 'ask' },
      { author: 'claude', html: '<p>The wrapper catches <code>Exception</code> around the whole call, so a <code>ValueError</code> from the client is logged and replaced by the fallback label. That also hides real bugs in the client, which is why the traceback never reaches the caller.</p><pre><code>try {\n  return classify(label);\n} catch (error) {\n  return fallbackLabel(error);\n}</code></pre><p>Catch only the client\'s own error type and let everything else reach the caller, so a bug in <code>classify</code> keeps its traceback. The fallback then covers the failures it was written for and nothing else.</p>', createdAt: ago(3), model: 'claude-opus-5-5' },
    ] },
    ...pullRequest.threads,
    lastWordHuman(thread('bbbbbbbb-2222-2222-2222-222222222222', 'src/export/new_streaming_writer.ts', 6, 'Flush after every record, or only at the end of the stream?', 12)),
    thread('cccccccc-3333-3333-3333-333333333333', 'src/export/renamed_writer.ts', 5, 'Keep the old export name as an alias for one release', 40),
    thread('dddddddd-4444-4444-4444-444444444444', 'docs/README.md', 7, 'Document the new --stream flag and its exit codes in the usage section', 55, true),
  ],
  github: [{ id: 'g-files-1', location: 'src/auth/user.ts:9', text: 'Could this return early?', status: 'Open', url: 'https://github.com/acme/app/pull/142#discussion_r1', path: 'src/auth/user.ts', side: 'new', startLine: 9, endLine: 9, outdated: false, resolved: false, pending: false,
    messages: [{ id: 'gm1', author: 'alice', avatarUrl: '', html: '<p>Could this return early instead of nesting?</p>', body: 'Could this return early instead of nesting?', canDelete: false, canEdit: false, canHide: false, canReact: false, edited: false, reactions: [], pending: false, createdAt: ago(80) }] }],
};
const freshThreadState: OverviewState = { ...filesTabState, threads: filesTabState.threads.map((each) => each.id === 'bbbbbbbb-2222-2222-2222-222222222222' ? { ...each, status: '' } : each) };
const filesTabScene = (width: number, extra: readonly Step[] = [], tail: readonly Step[] = []): Scene => ({
  state: filesTabState, messages: [{ state: filesTabState }, { ...filesMessage, files: filesTabFiles }], saved: { view: 'files' }, width, height: 900, steps: [...extra, ...tail],
});
const formsScene = (width: number): Scene => ({
  ...filesTabScene(width, formChecks(width)), saved: { view: 'files', composer: { path: 'src/auth/user.ts', side: 'new', start: 6, end: 6, text: '' } },
});
const guideScene = (width: number): Scene => ({ ...filesTabScene(width), saved: { view: 'code', order: 'guide' }, steps: [
  { expect: '.chapter-code .file[data-path="src/auth/user.ts"] td.num.cited', count: 3 }, { scrollTo: '.step-wrap[data-key="g0.0"]', scroll: 0 }, ...tabsRowChecks(width === 1280 ? 'files-tab-guide.png' : `files-tab-guide-${width}.png`),
  { scrollTo: `.chapter-code ${userThread}` }, { differs: [userThread, '.chapter-code .diff', 'background-color'] }, { css: [userThread, '', 'border-top-style', 'solid'] }, { css: [userThread, '', 'border-top-width', '1px'] },
  { expect: `${userThread} > summary .source`, text: 'Local' }, { expect: `${userThread} > summary .state`, text: '· answered' }, { absent: `${userThread} .pill` }, { absent: `${userThread} .actions button:visible:text-is("Publish")` },
  { expect: `${userThread} .actions button.reply:not(.quiet)` }, { single: ['.actions, .composer-actions', 'button.primary, button.agent'] }, { center: userThread, shot: `files-tab-guide-thread-${width}.png` },
] });
const userThread = '#thread-11111111-1111-1111-1111-111111111111';
const resolvedThread = '#thread-22222222-2222-2222-2222-222222222222';
const longTitled = '#thread-aaaaaaaa-1111-1111-1111-111111111111';
const githubThread = '#thread-g-files-1';
const userHead = '.file[data-path="src/auth/user.ts"] > .file-head';
const longHead = `.file[data-path="${longPath}"] > .file-head`;
/** The Threads panel opens from the header in the agent panel's place: open threads first, All adds resolved ones, and it closes again. */
const threadsPanelChecks = (width: number): Step[] => [
  { absent: '#threads-panel:visible' }, { expect: '#threads-toggle[aria-pressed=false] .count', text: '6' },
  { click: '#threads-toggle', expect: '#threads-panel .threads-list .nav-thread', count: 6 }, { expect: '#threads-toggle[aria-pressed=true]' }, { absent: '#agent-panel:visible' }, { inside: ['#claude-chip > svg', '#head'] }, { onScreen: '#claude-chip' },
  { expect: '#threads-panel .threads-head', text: '6 open' }, { expect: '.threads-filters button[aria-pressed=true]', text: 'Open' },
  { click: '.threads-filters button:has-text("All")', expect: '#threads-panel .nav-thread', count: 8 }, { expect: '#threads-panel .nav-thread.resolved .nav-kind', count: 2 },
  { expect: '#threads-panel .nav-thread.github .nav-kind svg' }, { expect: '#threads-panel .nav-thread .thread-where' },
  { css: ['#threads-panel .nav-thread .nav-name', '', 'text-overflow', 'ellipsis'] }, { css: ['#threads-panel .nav-thread .nav-name', '', 'white-space', 'nowrap'] },
  { inside: ['#threads-panel .threads-head', '#threads-panel'] }, { onScreen: '#threads-close' }, { noScroll: true }, { shot: `files-tab-threads-${width}.png` },
  { click: '#threads-close', absent: '#threads-panel:visible' }, { expect: '#threads-toggle[aria-pressed=false]' },
];
/** The tabs row holds only the tabs; the diff toolbar under it starts with the filter over the file list, then the list toggle, the range, progress and View. */
const tabsRowChecks = (shot?: string): Step[] => [
  { expect: '#code-bar #diff-controls #range:visible' }, { expect: '#code-bar #view-menu:visible' }, { expect: '#code-bar #reviewed .ring' }, { absent: '#reviewed .bar' }, { absent: '#tabs-row #reviewed' }, { absent: '#tabs-row #range' },
  { expect: '#head #status-button:visible' }, { absent: '#unified' }, { absent: '#split' }, { absent: '#nav-order' },
  { after: ['#nav-toggle', '#filter-menu'] }, { after: ['#range', '#nav-toggle'] }, { after: ['#reviewed', '#range'] }, { after: ['#view-menu', '#reviewed'] }, { after: ['#push-split', '#status-button'] },
  { level: ['#reviewed', '#range'] }, { level: ['#range', '#view-menu'] }, { level: ['#status-button', '#finish-review'] },
  { tallest: ['#tabs-row', 44] }, { tallest: ['#code-bar', 44] }, { tallest: ['#range', 30] }, { tallest: ['#view-menu', 30] }, { tallest: ['#status-button', 30] }, { tallest: ['#reviewed', 24] },
  { inside: ['#tabs-row', '#tabs-row'] }, { inside: ['#code-bar', '#code-bar'] }, { inside: ['#diff-controls', '#code-bar'] }, { inside: ['#view-menu', '#code-bar'] }, { inside: ['#reviewed', '#code-bar'] }, { inside: ['#range', '#code-bar'] }, { noScroll: true },
  ...shot ? [{ shot } as Step] : [],
];
const treeChecks = (width: number): Step[] => [
  { expect: '#files > .file:first-child[data-path="docs/README.md"]' }, { expect: '#files > .file:last-child[data-path="src/service/classification/hierarchical_taxonomy_classifier_with_fallback.py"]' },
  { expect: '#file-filter:visible' }, { tallest: ['#file-filter', 30] }, { after: ['#filter-menu', '#filter-box'] }, { absent: '#search-toggle' }, { expect: '#diff-controls #nav-toggle:visible' }, { absent: '#fold-all' }, { absent: '#nav-split' },
  { css: ['#file-nav', '', 'border-top-style', 'none'] }, { absent: '#nav-threads' }, { absent: '#nav-col .nav-thread' },
  // The list's own heading only folds it on a narrow page; wide, the Files tab already names it.
  width > 1000 ? { absent: '#file-nav > .nav-head:visible' } : { expect: '#file-nav > .nav-head', text: 'Files' }, { tallest: ['#file-nav .nav-file', 26] }, { css: ['#filter-menu', '', 'border-top-style', 'none'] },
  // One unbroken line runs down the file list's right edge, from the tabs through the header's bottom strip to the list.
  ...width > 1000 ? [{ flush: ['#nav-tools', '#nav-col', 0.5] }, { css: ['#nav-tools', '::after', 'bottom', '-20px'] }, { css: ['#nav-tools', '::after', 'top', '-8px'] }] as Step[] : [],
  { absent: '.nav-file .badge:text-is("M")' }, { absent: '.badge.modified' }, { expect: '#file-nav .badge.added', text: 'A' }, { expect: '#file-nav .badge.deleted', text: 'D' }, { expect: '#file-nav .badge.renamed', text: 'R' },
  ...threadsPanelChecks(width),
  ...tabsRowChecks(),
  { shot: `files-tab-${width}.png` },
];
/** At rest the header shows the path, counts and Viewed only; its actions take no room and never cover them. */
const headChecks = (width: number): Step[] => [
  { hover: '#nav-col' }, { css: [`${userHead} .head-actions > span`, '', 'max-width', '0px'] }, { css: [`${userHead} .head-actions > span`, '', 'opacity', '0'] }, { tallest: [userHead, 44] },
  { absent: `${userHead} .badge` }, { next: [`${userHead} .stats`, `${userHead} .name`, 24] },
  { absent: `${longHead} .badge` }, { tallest: [`${longHead} .stats`, 24] }, { inside: [`${longHead} .name`, longHead] }, { inside: [`${longHead} label.viewed`, longHead] }, { after: [`${longHead} label.viewed`, `${longHead} .comments`] },
  { expect: '.file[data-path="docs/README.md"] > .file-head .head-actions button:not([hidden]):text-is("Preview")' }, { expect: `${userHead} .head-actions button[hidden]:text-is("Preview")` }, { shot: `files-tab-head-rest-${width}.png` },
  { hover: userHead }, { css: [`${userHead} .head-actions > span`, '', 'opacity', '1'] }, { tallest: [`${userHead} .head-actions button:not([hidden])`, 28] }, { inside: [`${userHead} .head-actions > span`, userHead] },
  { after: [`${userHead} .head-actions > span`, `${userHead} .stats`] }, { after: [`${userHead} .comments`, `${userHead} .head-actions > span`] }, { after: [`${userHead} label.viewed`, `${userHead} .comments`] }, { level: [`${userHead} .name`, `${userHead} .head-actions button:not([hidden])`] }, { shot: `files-tab-head-hover-${width}.png` },
  { hover: longHead }, { after: [`${longHead} .head-actions > span`, `${longHead} .stats`] }, { after: [`${longHead} .comments`, `${longHead} .head-actions > span`] }, { after: [`${longHead} label.viewed`, `${longHead} .comments`] }, { inside: [`${longHead} .name`, longHead] }, { tallest: [`${longHead} .head-actions button:not([hidden])`, 28] }, { shot: `files-tab-head-hover-long-${width}.png` },
  { hover: '#nav-col' }, { focus: `${userHead} .head-actions button:last-child` }, // The reveal clips what leaves its box, so the focus ring sits inside the button instead of leaving a fragment.
  { press: 'Shift' }, { css: [`${userHead} .head-actions button:focus`, '', 'outline-offset', '-2px'] }, { css: [`${userHead} .head-actions > span`, '', 'opacity', '1'] }, { after: [`${userHead} .comments`, `${userHead} .head-actions > span`] }, { shot: `files-tab-head-focus-${width}.png` },

];
/** A message is a name line (avatar, name, mode and time) over its text; messages in a thread split by a hairline, and Files and Conversation draw them alike. */
const messageChecks: Step[] = [
  { expect: `${userThread} > .msg`, count: 2 }, { expect: `${userThread} .msg > .msg-head > .avatar`, count: 2 }, { expect: `${userThread} .msg .orb-avatar` }, { absent: `${userThread} .msg .chip.intent` },
  { expect: `${userThread} .msg:not(.from-agent) .msg-meta`, text: 'Ask · ' }, { expect: `${userThread} .msg .msg-meta .when`, count: 2 }, { css: [`${userThread} .msg:not(.from-agent)`, '', 'background-color', 'rgba(0, 0, 0, 0)'] }, { css: [`${userThread} .msg:not(.from-agent)`, '', 'border-top-style', 'none'] },
  // The name line and the text differ, so the eye finds who spoke before what was said.
  { differs: [`${userThread} .msg-meta`, `${userThread} .msg-text`, 'font-size'] }, { differs: [`${userThread} .msg-meta`, `${userThread} .msg-text`, 'color'] }, { absent: `${userThread} .msg-name` },
  { css: [`${userThread} > .msg ~ .msg`, '', 'border-top-style', 'solid'] }, { css: [`${userThread} > .msg ~ .msg`, '', 'border-top-width', '1px'] },
  { level: [`${userThread} .msg:not(.from-agent) .avatar`, `${userThread} .msg:not(.from-agent) .msg-meta`] }, { after: [`${userThread} .msg:not(.from-agent) .msg-meta`, `${userThread} .msg:not(.from-agent) .avatar`] },
  { after: [`${userThread} .msg:not(.from-agent) .msg-text`, `${userThread} .msg:not(.from-agent) .avatar`] }, { below: [`${userThread} .msg:not(.from-agent) .msg-text`, `${userThread} .msg:not(.from-agent) .msg-head`] },
  // Files and Conversation: the same size, weight and color for name, meta and text.
  ...['meta', 'text'].flatMap((part): Step[] => ['font-size', 'font-weight', 'color'].map((property): Step => ({ same: [`${userThread} .msg:not(.from-agent) .msg-${part}`, `#timeline .timeline-item.comment .msg-${part}`, property] }))),
];
/** A thread is a raised card with its own header, its messages split by hairlines and its actions at the foot; Reply and Resolve show, Publish and Archive wait in ···. */
const userDiff = '.file[data-path="src/auth/user.ts"] .diff';
const threadChecks = (width: number): Step[] => [
  { center: userThread }, { flush: [userThread, `${userHead} label.viewed`, 3] }, { css: [`${userHead} label.viewed`, '', 'border-top-left-radius', '999px'] },
  // The card keeps its own surface and border, so it stands apart from the code.
  { differs: [userThread, userDiff, 'background-color'] }, { css: [userThread, '', 'border-top-style', 'solid'] }, { css: [userThread, '', 'border-top-width', '1px'] }, { css: [userThread, '', 'border-left-width', '1px'] },
  { absent: `${userThread} > summary .title` }, { expect: `${userThread} > summary .source`, text: 'Local' }, { expect: `${userThread} > summary .state`, text: '· answered' }, { expect: `${userThread} > summary .source svg` }, { level: [`${userThread} > summary .source svg`, `${userThread} > summary .source`] }, { absent: `${userThread} .pill` },
  { css: [`${userThread} > summary .at`, '', 'display', 'none'] }, { tallest: [`${userThread} > summary`, 32] },
  ...messageChecks,
  { expect: `${userThread} .actions button:visible:text-is("Reply")` }, { expect: `${userThread} .actions button:visible:text-is("Resolve")` }, { expect: `${userThread} .actions button.reply:not(.quiet)` }, { expect: `${userThread} .actions button.resolve:not(.quiet)` }, { expect: `${userThread} .actions button.reply svg` }, { expect: `${userThread} .actions button.resolve svg` },
  { absent: `${userThread} .actions button:visible:text-is("Publish")` }, { absent: `${userThread} .actions :visible:text-is("Archive")` }, { absent: `${userThread} .actions button:has-text("Publish")` }, { absent: '.thread-menu' },
  { tallest: [`${userThread} .actions`, 30] }, { after: [`${userThread} .actions .reply`, `${userThread} .actions .resolve`] }, { after: [`${userThread} .actions .resolve`, `${userThread} .actions .more`] }, { level: [`${userThread} .actions .reply`, `${userThread} .actions .resolve`] }, { level: [`${userThread} .actions .resolve`, `${userThread} .actions .more`] },
  { flush: [`${userThread} .actions .reply`, userThread, 14] }, { single: ['.actions, .composer-actions', 'button.primary, button.agent'] },
  { shot: `files-tab-thread-${width}.png` },
  { hover: `${userThread} .msg` }, { shot: `files-tab-thread-hover-${width}.png` },
  { focus: `${userThread} .actions button:text-is("Reply")` }, { shot: `files-tab-thread-focus-${width}.png` },
  { click: `${userThread} .actions .more`, expect: '.thread-menu .picker-row:has-text("Archive")' }, { expect: '.thread-menu .picker-row:has-text("Publish to GitHub")' }, { inside: ['.thread-menu', 'body'] }, { below: ['.thread-menu', '#tabs-row'] }, { tallest: ['.thread-menu .picker-row', 30] },
  { shot: `files-tab-thread-menu-${width}.png` },
  { press: 'Escape', absent: '.thread-menu' },
  { center: githubThread }, { same: [githubThread, userThread, 'border-top-color'] }, { differs: [githubThread, userDiff, 'background-color'] }, { flush: [githubThread, `${userHead} label.viewed`, 3] },
  // A GitHub comment has no title of its own, so the head doesn't repeat its first line.
  { absent: `${githubThread} > summary .title` }, { expect: `${githubThread} > summary .source`, text: 'On GitHub' }, { expect: `${githubThread} > summary .state`, text: '· open' }, { expect: `${githubThread} > summary .source ${tanuki}` }, { after: [`${githubThread} > summary .gap`, `${githubThread} > summary .source`] },
  // The kind in its color and semibold, as the sidebar icon and the hover card show it; the status in grey like the place.
  { click: '#threads-toggle' }, { click: '.threads-filters button:has-text("All")' },
  { same: [`${githubThread} > summary .source`, '#threads-panel .nav-thread.github:not(.resolved) .nav-kind', 'color'] }, { same: [`${userThread} > summary .source`, '#threads-panel .nav-thread.local:not(.resolved) .nav-kind', 'color'] },
  { same: [`${resolvedThread} > summary .source`, '#threads-panel .nav-thread.resolved .nav-kind', 'color'] }, { differs: [`${githubThread} > summary .source`, `${userThread} > summary .source`, 'color'] },
  // Grey means done: an open thread's icon never shares the resolved grey.
  { differs: ['#threads-panel .nav-thread.local:not(.resolved) .nav-kind', '#threads-panel .nav-thread.resolved .nav-kind', 'color'] }, { differs: [`${userThread} > summary .source`, `${resolvedThread} > summary .source`, 'color'] }, { click: '#threads-close' },
  { css: [`${githubThread} > summary .source`, '', 'font-weight', '600'] }, { css: [`${githubThread} > summary .state`, '', 'font-weight', '400'] }, { same: [`${githubThread} > summary .state`, `${githubThread} > summary .at`, 'color'] },
  { shot: `files-tab-thread-github-${width}.png` },
  { click: `${githubThread} .actions .more`, expect: '.thread-menu .picker-row:has-text("Open on GitHub")' }, { press: 'Escape', absent: '.thread-menu' },
  { center: resolvedThread }, { absent: `${resolvedThread}[open]` }, { expect: `${resolvedThread} > summary .source`, text: 'Local' }, { expect: `${resolvedThread} > summary .state`, text: '· resolved' }, { tallest: [resolvedThread, 36] }, { differs: [resolvedThread, userDiff, 'background-color'] }, { absent: `${resolvedThread} .actions:visible` },
  { shot: `files-tab-thread-resolved-${width}.png` },
  { center: longTitled }, { tallest: [`${longTitled} > summary`, 32] }, { absent: `${longTitled} > summary .title` }, { inside: [`${longTitled} > summary .source`, longTitled] }, { shot: `files-tab-thread-long-${width}.png` },
  { expect: '#thread-more-11111111-1111-1111-1111-111111111111' },
];
/** The new-comment form and the reply form share the thread card's shape: solid border, neutral header, one filled button per row. */
const formChecks = (width: number): Step[] => [
  { center: '.thread.draft' }, { differs: ['.thread.draft', userDiff, 'background-color'] }, { css: ['.thread.draft', '', 'border-top-style', 'solid'] }, { css: ['.thread.draft', '', 'border-top-width', '1px'] }, { css: ['.thread.draft > .strip', '', 'background-color', 'rgba(0, 0, 0, 0)'] },
  { expect: '.thread.draft > .strip .title', text: 'New comment' }, { expect: '.thread.draft > .strip .seg button[aria-pressed=true]', text: 'Local' }, { expect: '.thread.draft > .strip button:text-is("Suggest change")' }, { absent: '.thread.draft > .strip .source' }, { absent: '.thread.draft > .strip .muted:text-is("Line 6")' },
  { expect: '.thread.draft .composer-actions button:text-is("Cancel").quiet' }, { expect: '.thread.draft .composer-actions button.agent', text: 'Ask' }, { expect: '.thread.draft .composer-actions button.agent-outline', text: 'Implement' }, { single: ['.actions, .composer-actions', 'button.primary, button.agent'] }, { flush: ['.thread.draft .composer-actions button.agent', '.thread.draft', 14] },
  { flush: ['.thread.draft', `${userHead} label.viewed`, 3] }, { shot: `files-tab-form-new-${width}.png` },
  { click: '.thread.draft > .strip .seg button:text-is("On GitHub")' }, { css: ['.thread.draft', '', 'border-top-style', 'solid'] }, { css: ['.thread.draft > .strip', '', 'background-color', 'rgba(0, 0, 0, 0)'] }, { single: ['.actions, .composer-actions', 'button.primary, button.agent'] }, { shot: `files-tab-form-github-${width}.png` },
  { click: '.thread.draft > .strip .seg button:text-is("Local")' }, { click: '.thread.draft .composer-actions button:text-is("Cancel")' }, { absent: '.thread.draft' },
  { center: userThread }, { click: `${userThread} .actions .reply`, expect: `${userThread} textarea` }, { css: [userThread, '', 'border-top-style', 'solid'] }, { expect: `${userThread} > .msg`, count: 2 }, { expect: `${userThread} .composer-actions button.agent`, text: 'Ask' }, { expect: `${userThread} .composer-actions button.agent-outline`, text: 'Implement' }, { single: ['.actions, .composer-actions', 'button.primary, button.agent'] }, { shot: `files-tab-form-reply-${width}.png` },
];
/** Lines a guide chapter's linked phrases cite carry a dot in the gutter. */
const citedChecks = (width: number): Step[] => [
  { expect: '.file[data-path="src/auth/user.ts"] td.num.cited', count: 3 }, { absent: '.file[data-path="src/api/client.ts"] td.num.cited' }, { css: ['.file[data-path="src/auth/user.ts"] td.num.cited', '::before', 'border-radius', '50%'] }, { css: ['.file[data-path="src/auth/user.ts"] td.num.cited', '::before', 'width', '6px'] },
  { scrollTo: '.file[data-path="src/auth/user.ts"]', shot: `files-tab-cited-${width}.png` },
];

const foldedHtml = '<details><summary>Test output</summary><p>All 12 passed.</p></details>';
const foldedPullRequest: OverviewState = {
  ...pullRequest, details: { ...pullRequest.details!, bodyHtml: foldedHtml },
  conversation: { ...pullRequest.conversation!, timeline: pullRequest.conversation!.timeline.map((item) => item.kind === 'comment' ? { ...item, bodyHtml: foldedHtml } : item) },
};

const gitlabFeatures: ForgeFeatures = { name: 'GitLab', updateBranchMethods: ['rebase'] };
const inGitlab = (made: Scene): Scene => ({ ...made, state: { ...made.state, features: gitlabFeatures }, messages: made.messages.map((message) => 'state' in message && message.state !== undefined ? { ...message, state: { ...message.state, features: gitlabFeatures } } : message) });
const octicon = 'svg[viewBox="0 0 24 25"]';
const tanuki = 'svg path[d^="M14.329 6.922"]';
/** A GitLab PR says GitLab wherever the page names its code host, shows GitLab's mark instead of GitHub's, and updates the branch with the one method GitLab has. */
const gitlabScenes: Record<string, Scene> = {
  'gitlab-files': inGitlab(filesTabScene(1280, [
    { expect: `${githubThread} > summary .source`, text: 'On GitLab' }, { absent: `${githubThread} > summary .source ${octicon}` }, { expect: `${githubThread} > summary .source svg` },
    { shot: 'gitlab-files.png' },
    { click: `${githubThread} .actions .more`, expect: '.thread-menu .picker-row:has-text("Open on GitLab")' }, { absent: '.thread-menu .picker-row:has-text("GitHub")' }, { absent: `.thread-menu ${octicon}` }, { expect: `.thread-menu ${tanuki}` }, { shot: 'gitlab-thread-menu.png' },
  ])),
  'gitlab-header': scene({ ...withMerge({ checks: checksWith({}), reviewers: [{ name: 'alice', state: 'approved' }] }, { state: 'behind', reviewDecision: 'approved', canUpdateBranch: true }), features: gitlabFeatures }, [
    { click: '#page-menu-button', expect: '#page-menu #pr', text: 'Open on GitLab' }, { absent: `#page-menu #pr ${octicon}` }, { expect: `#page-menu #pr ${tanuki}` }, { absent: '#page-menu :text("GitHub")' }, { shot: 'gitlab-page-menu.png' }, { press: 'Escape' },
    { absent: `#head ${octicon}` },
    { click: '#status-button', expect: '#update-branch', text: 'Update with rebase' }, { shot: 'gitlab-merge-menu.png' },
    { click: '#update-branch', absent: '.update-menu' }, { absent: '#merge-menu :text("GitHub")' },
  ], { width: 1280, height: 760, saved: { view: 'overview' } }),
  'update-menu-github': scene(withMerge({ checks: checksWith({}), reviewers: [{ name: 'alice', state: 'approved' }] }, { state: 'behind', reviewDecision: 'approved', canUpdateBranch: true }), [
    { click: '#status-button', expect: '#update-branch', text: 'Update branch' }, { click: '#update-branch', expect: '.update-menu .picker-row', count: 2 }, { expect: '.update-menu .picker-row:has-text("Update with rebase")' },
  ], { width: 1280, height: 760, saved: { view: 'overview' } }),
};

/** Scenes by name; `npm run render -- <name>` renders one, no name renders all. */
export const scenes: Readonly<Record<string, Scene>> = {
  'header-local': { ...scene({ ...pullRequest, localMode: true, headBranch: 'feature/streaming-export' }, [{ next: ['#byline', '#title', 24] }, { tallest: ['#byline', 26] }, { shot: 'header-local.png' }]), width: 1100, height: 400 },
  'files-tab-forms-1280': formsScene(1280), 'files-tab-forms-1100': formsScene(1100), 'files-tab-forms-900': formsScene(900), 'files-tab-forms-760': formsScene(760),
  'files-tab-1280': filesTabScene(1280, treeChecks(1280), [...headChecks(1280), ...citedChecks(1280), ...threadChecks(1280)]),
  'files-tab-1100': filesTabScene(1100, treeChecks(1100), [...headChecks(1100), ...citedChecks(1100), ...threadChecks(1100)]),
  'files-tab-900': filesTabScene(900, treeChecks(900), [...headChecks(900), ...citedChecks(900), ...threadChecks(900)]),
  'files-tab-760': filesTabScene(760, treeChecks(760), [...headChecks(760), ...citedChecks(760), ...threadChecks(760)]),
  // Sidebar toggle and collapse-all moved into the View menu.
  'files-tab-view-menu': filesTabScene(1280, [
    { click: '#view-menu', expect: '.toolbar-menu .picker-list > .layout-seg:first-child' }, { expect: '.toolbar-menu .layout-seg button[aria-checked=true]', text: 'Unified' }, { expect: '.toolbar-menu .layout-seg button', count: 2 }, { tallest: ['.toolbar-menu .layout-seg', 32] }, { inside: ['#diff-controls .toolbar-menu', 'body'] }, { onScreen: '#diff-controls .toolbar-menu' }, { below: ['#diff-controls .toolbar-menu', '#tabs-row'] },
    { click: '.toolbar-menu .layout-seg button:text-is("Split")', expect: '.toolbar-menu .layout-seg button[aria-checked=true]', text: 'Split' }, { expect: '.toolbar-menu' }, { click: '.toolbar-menu .layout-seg button:text-is("Unified")', expect: '.toolbar-menu .layout-seg button[aria-checked=true]', text: 'Unified' },
    { expect: '.toolbar-menu .picker-row:has-text("File list")' }, { expect: '.toolbar-menu .picker-row:has-text("Collapse all files")' }, { expect: '.toolbar-menu .picker-row:has-text("Collapse all comments")' }, { inside: ['.toolbar-menu', 'body'] }, { after: ['.toolbar-menu .picker-row[aria-checked=true] .check', '.toolbar-menu .picker-row[aria-checked=true] .text'] },
    { after: ['#tab-files', '#tab-conversation'] }, { after: ['#tab-guide', '#tab-files'] }, { css: ['#reviewed', '', 'font-variant-numeric', 'tabular-nums'] }, { css: ['#tab-files', '', 'font-weight', '500'] }, { css: ['#files-count', '', 'background-color', 'rgba(0, 0, 0, 0)'] }, { shot: 'files-tab-view-menu.png' },
    { click: '.toolbar-menu .picker-row:has-text("Collapse all files")', expect: '.file.collapsed', count: 7 }, { click: '.toolbar-menu .picker-row:has-text("Collapse all files")', absent: '.file.collapsed' },
    { click: '.toolbar-menu .picker-row:has-text("File list")', expect: '#files-layout.list-hidden' }, { absent: '#nav-col:visible' }, { absent: '#nav-toggle.filtered' },
  ]),
  'files-tab-view-menu-760': filesTabScene(760, [
    { click: '#view-menu', expect: '.toolbar-menu .picker-list > .layout-seg:first-child' }, { inside: ['#diff-controls .toolbar-menu', 'body'] }, { onScreen: '#diff-controls .toolbar-menu' }, { below: ['#diff-controls .toolbar-menu', '#tabs-row'] }, { noScroll: true }, { shot: 'files-tab-view-menu-760.png' },
  ]),
  // Keyboard and screen reader contract of a toolbar menu: menu role, expanded state, arrows between rows, Escape back to the button.
  'files-tab-view-menu-keyboard': filesTabScene(1280, [
    { click: '#view-menu', expect: '#view-menu[aria-expanded=true]' }, { expect: '#diff-controls .toolbar-menu[role=menu]' }, { same: ['.toolbar-menu .picker-row.agent-icon > svg:not(.check)', '#claude-chip > svg:first-child', 'color'] },
    { focus: '.toolbar-menu [role=menuitemcheckbox]:has-text("Hide whitespace changes")' },
    { press: 'ArrowDown', expect: '.toolbar-menu [role=menuitemcheckbox]:has-text("Group files by folder"):focus' },
    { press: 'ArrowUp', expect: '.toolbar-menu [role=menuitemcheckbox]:has-text("Hide whitespace changes"):focus' },
    { press: 'Escape', absent: '#diff-controls .toolbar-menu' }, { expect: '#view-menu:focus' }, { expect: '#view-menu[aria-expanded=false]' },
  ]),
  // A range other than all changes names itself on the button, or on its icon's tip when the row is tight.
  ...Object.fromEntries(widths.map((width): [string, Scene] => [`tabs-range-${width}`, { ...filesTabScene(width, [
    { expect: '#range.on' }, ...tabsRowChecks(), { expect: '#range .range-text', text: 'Since your last review' },
    { shot: `tabs-range-${width}.png` },
    // The menu opens under its button, also with the file list hidden; where it would run off the page it moves in.
    ...[false, true].flatMap((listHidden): Step[] => [
      ...listHidden ? [{ click: '#nav-toggle', expect: '#files-layout.list-hidden' }] : [],
      { click: '#range', wait: 300, expect: '.range-menu:visible' }, { below: ['.range-menu', '#range'] }, { onScreen: '.range-menu' },
      ...width >= 1100 ? [{ leftFlush: ['.range-menu', '#range-anchor', 1] as const }] : [],
      { shot: `tabs-range-menu${listHidden ? '-list-hidden' : ''}-${width}.png` }, { press: 'Escape', absent: '.range-menu' },
    ]),
  ]), messages: [{ state: filesTabState }, { ...filesMessage, files: filesTabFiles, selection: { range: { kind: 'since' }, whitespace: false } }] }])),
  // Hiding the list while a filter narrows the files leaves a dot on View.
  'files-tab-filter-dot': filesTabScene(1280, [
    { fill: ['#file-filter', 'user'], expect: '#filter-menu[aria-pressed=true]' }, { absent: '#nav-toggle.filtered' }, { click: '#nav-toggle', expect: '#nav-toggle.filtered' }, { css: ['#nav-toggle', '::before', 'width', '6px'] },
  ]),
  // The Guide tab draws its threads as the same cards and marks the cited lines.
  'files-tab-guide': guideScene(1280), 'files-tab-guide-1100': guideScene(1100), 'files-tab-guide-900': guideScene(900), 'files-tab-guide-760': guideScene(760),
  ...gitlabScenes, ...mergeScenes, ...mergeCheckScenes, ...conversationScenes,
  'header-long-1280': headerFits(1280), 'header-long-1100': headerFits(1100), 'header-long-900': headerFits(900), 'header-long-760': headerFits(760),
  'header-actions': scene(pullRequest, [
    // Two rows: what the PR is and its actions, then the tabs with the viewed progress.
    { expect: '#files-bar > #head.head #title', text: 'Fix parser' }, { expect: '#files-bar > #tabs-row #tab-guide', text: 'Guide' }, { below: ['#tabs-row', '#head'] },
    { expect: '#tabs-row #tab-files', text: 'Files' }, { expect: '#tabs-row #tab-conversation', text: 'Conversation' }, { absent: '#view-overview, #view-code, #nav-order .seg' },
    { expect: '#code-bar #reviewed', text: '1 / 4 viewed' }, { absent: '#head #reviewed' }, { absent: '#file-nav > .nav-head:has-text("viewed")' },
    { expect: '#head #number', text: '#42' }, { expect: '#head #byline', text: 'fix/parser' }, { expect: '#head #byline', text: 'main' }, { expect: '#head #facts', text: '+24 −8' },
    { absent: '#head:has-text("wants to merge")' }, { absent: '#head:has-text("Opened")' },
    { expect: '#head #status-button:visible', text: 'Pre-commit failing' }, { absent: '#tabs-row #verdict, #tabs-row #check-status, #pr-state' }, { absent: '#unpushed-chip, #unpushed-anchor' },
    { expect: '#head #push-split #push:visible', text: 'Push 1' }, { next: ['#claude-anchor', '#threads-toggle', 12] }, { absent: '#files-bar #show-unpushed' }, { expect: '#claude-chip .chip-text', text: 'Claude' }, { absent: '#claude-chip .chip-text:has-text("Idle")' },
    { click: '#page-menu-button', expect: '#page-menu #pr', text: 'Open on GitHub' },
    { expect: '#page-menu #terminal', text: 'Open in terminal' }, { absent: '#agent-panel #terminal' }, { expect: '#page-menu #link-pr', text: 'Link a PR' }, { expect: '#page-menu #refresh', text: 'Refresh' }, { absent: '#refresh-button, #head > #refresh' }, { shot: 'header-menu.png' },
    { click: '#remove-worktree', expect: '.ask-menu .ask-text', text: '1 commit GitHub does not have', shot: 'header-remove.png' },
    { click: '.ask-menu button:has-text("Cancel")', absent: '.ask-menu' },
    { click: '#page-menu-button' }, { click: '#link-pr', expect: '#page-menu .link-form input:focus', shot: 'header-link.png' },
    { click: '#head-gap' }, { click: '#push-menu', expect: '#unpushed-menu #show-unpushed', text: 'Show changes' },
    { expect: '#unpushed-menu', text: 'Use the configured limit' }, { absent: '#unpushed-menu #push', shot: 'header-unpushed.png' },
    { click: '#show-unpushed', expect: '#tab-files[aria-selected=true]' },
  ], { saved: { view: 'code' } }),
  // The header's status words: one failing check by name, the review as Approved or Changes requested with who on hover, nothing for a passing PR.
  'header-status': scene({ ...pullRequest, details: { ...pullRequest.details!, reviewers: [{ name: 'alice', state: 'changes' }, { name: 'bob', state: 'approved' }], checks: [{ name: 'Check', state: 'failure' }, { name: 'Pre-commit', state: 'failure' }] } }, [
    { expect: '#status-button:visible', text: '2 checks failing' }, { expect: '#status-button[title="Check, Pre-commit are failing. Changes requested by alice"]' },
    { send: { state: { ...pullRequest, details: { ...pullRequest.details!, reviewers: [{ name: 'bob', state: 'requested' }], checks: [{ name: 'Check', state: 'success' }] } } }, absent: '#status-button[data-tone=bad]' },
  ], { saved: { view: 'code' } }),
  // Copy icons and the title's pencil show on hover; clicking the title edits it.
  'header-hover': scene(pullRequest, [
    { css: ['#number .ref svg.copy', '', 'display', 'none'] }, { css: ['#edit-title', '', 'opacity', '0'] }, { css: ['#change-base', '', 'opacity', '0'] },
    { hover: '#number .ref', css: ['#number .ref svg.copy', '', 'display', 'block'] }, { hover: '#title', css: ['#edit-title', '', 'opacity', '1'] }, { hover: '#byline .ref', css: ['#change-base', '', 'opacity', '1'] },
    { click: '#title', expect: '#title-form input:focus' }, { absent: '#title:visible' },
  ], { saved: { view: 'code' } }),
  // Pages saved before the Guide, Files and Conversation tabs keep their place; a page nothing was saved for opens on Guide.
  'saved-default': scene(pullRequest, [{ expect: '#tab-conversation[aria-selected=true]' }, { absent: '#tab-guide[aria-selected=true]' }, { expect: '#panel-overview:visible' }]),
  'saved-guided-layout': scene(pullRequest, [{ expect: '#tab-guide[aria-selected=true]' }, { expect: '#files .step-wrap' }], { saved: { layout: 'guided' } }),
  'saved-code-guide': scene(pullRequest, [{ expect: '#tab-guide[aria-selected=true]' }], { saved: { view: 'code', order: 'guide' } }),
  'saved-code-files': scene(pullRequest, [{ expect: '#tab-files[aria-selected=true]' }, { absent: '.step-wrap' }], { saved: { view: 'code', order: 'files' } }),
  'saved-overview': scene(pullRequest, [{ expect: '#tab-conversation[aria-selected=true]' }, { expect: '#panel-overview:visible' }, { expect: '#tab-conversation .count', text: '2' }], { saved: { view: 'overview' } }),
  'header-readonly': scene({ ...pullRequest, details: { ...pullRequest.details!, canEdit: false } }, [
    { expect: '#push-menu:visible', text: '1 unpushed' }, { absent: '#push:visible' },
  ], { saved: { view: 'code', order: 'guide' } }),
  'header-permission-change': scene(pullRequest, [
    { expect: '#push:visible' },
    { send: { state: { ...pullRequest, details: { ...pullRequest.details!, canEdit: false } } }, absent: '#push:visible' },
  ], { saved: { view: 'code' } }),
  // Push shows it is working until the extension answers, then hides until the next state recounts.
  'header-pushing': scene(pullRequest, [
    { click: '#push', expect: '#push.busy', text: 'Pushing…' }, { expect: '#push[disabled]', shot: 'header-pushing.png' },
    { send: { error: 'GitHub refused the push.' }, expect: '#push:visible', text: 'Push 1' }, { absent: '#push.busy' },
    { click: '#push', expect: '#push.busy' }, { send: { done: 'push', notice: { text: 'Pushed to GitHub.' } }, absent: '#push:visible' }, { expect: '#notice', text: 'Pushed to GitHub.' },
  ], { saved: { view: 'overview' } }),
  'header-connection-change': scene(pullRequest, [
    { click: '#page-menu-button', expect: '#terminal' },
    { send: { state: { ...pullRequest, claude: { ...pullRequest.claude, link: { delivering: true, terminal: true } } } }, absent: '#terminal' },
    { absent: '#remove-worktree' }, { click: '#page-menu-button', absent: '#terminal' }, { absent: '#remove-worktree' },
  ], { saved: { view: 'code' } }),
  'header-placement': scene(pullRequest, [
    { expect: '#head #page-menu-button:visible' }, { absent: '#tabs-row #page-menu-button' },
    { expect: '#code-bar #reviewed', text: '1 / 4 viewed' }, { expect: '#head #push-split:visible' },
    { absent: '#tabs-row #push-split' },
  ], { saved: { view: 'code' } }),
  'header-terminal': scene(pullRequest, [
    { click: '#page-menu-button', expect: '#page-menu #terminal', text: 'Open in terminal' }, { absent: '#agent-panel #terminal' },
  ], { saved: { view: 'code' } }),
  'header-link-form': scene(pullRequest, [
    { click: '#page-menu-button' }, { click: '#link-pr', expect: '#page-menu .link-form input:focus' },
  ], { saved: { view: 'code' } }),
  'header-progress': scene(pullRequest, [
    { absent: '#file-nav > .nav-head:has-text("viewed")' },
    { click: '#tab-guide', absent: '#file-nav > .nav-head:has-text("viewed")' },
  ], { saved: { view: 'code' } }),
  'overview-order': scene(pullRequest, [
    { expect: '#panel-overview .main-col > section:first-child #body' }, { expect: '#opened', text: 'octo opened this' }, { expect: '#opened', text: 'Updated' },
    { absent: '#panel-overview .guide-intro' }, { absent: '#panel-overview :has-text("Read in guide order")' },
  ], { saved: { view: 'overview' } }),
  'overview-linked': scene(pullRequest, [
    { absent: '#linked:visible' },
    { send: { state: { ...pullRequest, linked: [{ key: 'acme/api#7', repository: 'acme/api', sources: ['manual'], unpushed: 0, local: false,
      pullRequest: { number: 7, title: 'Handle empty responses', url: 'https://github.com/acme/api/pull/7', state: 'open', draft: false, headBranch: 'fix/empty', headOid: 'b'.repeat(40), canPush: false } }] } },
      expect: '#linked:visible #linked-rows', text: '#7 Handle empty responses', shot: 'overview-linked.png' },
    { send: { state: pullRequest }, absent: '#linked:visible' },
  ], { saved: { view: 'overview' } }),
  'overview-checks': scene(pullRequest, [
    { expect: '#merge-menu #checks li', count: 2 }, { absent: '#merge-status :has-text("failing check")' },
    { absent: '#merge-status :has-text("All checks passed")' }, { expect: '#checks li:has-text("Pre-commit")', count: 1 },
  ], { saved: { view: 'overview' } }),
  // Folded sections show our chevron, not the browser's triangle: no list marker, a drawn 14 px chevron that turns when closed.
  'fold-markers': scene(foldedPullRequest, [
    { click: '#tab-conversation' },
    { css: ['#body details > summary', '', 'list-style-type', 'none'] }, { css: ['#body details > summary', '::before', 'width', '14px'] }, { css: ['#body details > summary', '::before', 'transform', 'matrix(0, -1, 1, 0, 0, 0)'] },
    { click: '#body details > summary' }, { css: ['#body details > summary', '::before', 'transform', 'none'] }, { shot: 'fold-markers.png' },
    { css: ['.msg-text details > summary', '', 'list-style-type', 'none'] }, { css: ['.msg-text details > summary', '::before', 'width', '14px'] },
  ], { width: 900, height: 600 }),
  'overview-details': scene(pullRequest, [
    { css: ['#pick-assignees', '', 'opacity', '0'] }, { hover: '#details-box section:has(#pick-assignees)' }, { css: ['#pick-assignees', '', 'opacity', '1'] }, { expect: '#details-box #pick-assignees:visible' },
    { expect: '#details-box #pick-labels:visible' }, { expect: '#details-box #pick-milestone:visible' }, { expect: '#details-box #development:visible' },
  ], { saved: { view: 'overview' } }),
  'overview-pick-assignees': scene(pullRequest, [
    { click: '#pick-assignees', expect: '#details-box .picker input[placeholder="Filter people"]' },
  ], { saved: { view: 'overview' } }),
  'overview-pick-labels': scene(pullRequest, [
    { click: '#pick-labels', expect: '#details-box .picker input[placeholder="Filter labels"]' },
  ], { saved: { view: 'overview' } }),
  // Keyboard and screen reader contract of the picker: combobox role, expanded state, focus kept in the search while arrows mark rows, Escape back to the button.
  'overview-pick-keyboard': scene({ ...pullRequest, details: { ...pullRequest.details!, labels: [{ name: 'bug', color: 'd73a4a' }, { name: 'enhancement', color: 'a2eeef' }] } }, [
    { click: '#pick-labels', expect: '#pick-labels[aria-expanded=true]' }, { expect: '#details-box .picker input[role=combobox]:focus' },
    { press: 'ArrowDown', expect: '.picker .picker-row:nth-child(1)[data-highlighted]' }, { expect: '.picker input[role=combobox]:focus' }, { expect: '.picker input[aria-activedescendant]' },
    { press: 'ArrowDown', expect: '.picker .picker-row:nth-child(2)[data-highlighted]' }, { absent: '.picker .picker-row:nth-child(1)[data-highlighted]' },
    { press: 'ArrowUp', expect: '.picker .picker-row:nth-child(1)[data-highlighted]' },
    { press: 'Escape', absent: '#details-box .picker' }, { expect: '#pick-labels:focus' }, { expect: '#pick-labels[aria-expanded=false]' },
  ], { saved: { view: 'overview' } }),
  'overview-pick-milestone': scene(pullRequest, [
    { click: '#pick-milestone', expect: '#details-box .picker input[placeholder="Filter milestones"]' },
  ], { saved: { view: 'overview' } }),
  'overview-secondary-merge': scene(pullRequest, [
    { click: '#status-button' }, { absent: '#merge.primary' }, { click: '#merge', expect: '#merge-form:visible' }, { expect: '#merge.primary' },
  ], { saved: { view: 'overview' } }),
  'overview-layout': scene(pullRequest, [
    { expect: '#panel-overview .main-col > section:first-child #body' },
    { absent: '#panel-overview .guide-intro' }, { expect: '#tab-conversation[aria-selected=true]' },
    { absent: '#linked:visible' }, { expect: '#merge-menu #checks li', count: 2 },
    { absent: '#merge-status :has-text("failing check")' }, { absent: '#merge-status :has-text("All checks passed")' },
    { expect: '#details-box #milestone', text: 'No milestone' }, { shot: 'overview-layout.png', full: true },
    { expect: '#details-box #pick-assignees:visible' },
    { click: '#pick-assignees', expect: '#details-box .picker input[placeholder="Filter people"]' },
    { click: '#pick-assignees' }, { click: '#pick-labels', expect: '#details-box .picker input[placeholder="Filter labels"]' },
    { click: '#pick-labels' }, { click: '#pick-milestone', expect: '#details-box .picker input[placeholder="Filter milestones"]', shot: 'overview-details.png' },
    { click: '#pick-milestone' }, { click: '#status-button' }, { click: '#merge', expect: '#merge-form:visible' },
    { click: '#merge-cancel' }, { click: '#tab-guide', expect: '#tab-guide[aria-selected=true]' }, { expect: '.guide-intro .section-head button', text: 'Rebuild' },
  ], { saved: { view: 'overview' } }),
  overview: scene(pullRequest, [{ css: ['.avatar.initials', '', 'font-size', '11px'] }, { absent: '#nav-toggle:visible' }, { absent: '#diff-controls:visible' }, { absent: '#range:visible' }, { absent: '#view-menu:visible' }, { expect: '#finish-review:visible', shot: 'overview.png', full: true }], { saved: { view: 'overview' } }),
  // A page saved before the Code tab remembers 'files' or 'guide' as its view; both open Code in that order.
  'code-files': scene(pullRequest, [
    { expect: '#tab-files[aria-selected=true]' }, { absent: '#tab-guide[aria-selected=true]' },
    { click: '#threads-toggle', expect: '#threads-panel .nav-thread .nav-name', text: 'Retry on timeout' }, { click: '#threads-close' },
    // Every line of the three unviewed files; README.md is Viewed and folded in both orders.
    { expect: '#files tr:is(.context,.add,.del)', count: 78 },
    { scrollTo: '#files', shot: 'code-files.png' },
    { scroll: 0, click: '#page-menu-button' }, { click: '#remove-worktree', expect: '.ask-text', text: 'It has 1 commit GitHub does not have', shot: 'remove-worktree.png' },
  ], { saved: { view: 'files' } }),
  'code-guide': scene(pullRequest, [
    { absent: '#tab-files[aria-selected=true]' }, { expect: '#tab-guide[aria-selected=true]' }, { absent: '#nav-order .seg' }, { absent: '#search-toggle:visible' },
    { expect: '#files tr:is(.context,.add,.del)', count: 78 }, { expect: '.folded-lines .folded-body[hidden=until-found] tr.context' },
    { expect: '.chapter-meta', text: '01 / 02' }, { expect: '.chapter.unplaced .chapter-title', text: 'Not in a chapter' }, { absent: '#nav-col:visible' },
    { expect: '.guide-intro .section-head button', text: 'Rebuild' }, { same: ['.guide-intro .section-head button svg', '#claude-chip > svg:first-child', 'color'] }, { absent: '#analyze' },
    { shot: 'code-guide.png' },
    { expect: '.folded-body[hidden]', count: 6 },
    { click: '.folded-lines .fold-lines', expect: '.folded-body[hidden]', count: 5 },
  ], { saved: { view: 'guide' } }),
  find: scene(pullRequest, [
    { absent: '#find-box:visible' },
    { send: { find: true }, stay: '#tab-files', expect: '#files-bar #find-box:visible #find-input:focus' }, { after: ['#find-box', '#tab-conversation'] },
    { tallest: ['#find-box', 28] },
    // The first match sits in folded lines, which open for it.
    { fill: ['#find-input', 'compute(1);'], wait: 400, expect: '#find-count', text: '1 of ' }, { expect: '.folded-body[hidden]', count: 5, shot: 'find.png' },
    { css: ['body', '::highlight(find-current)', 'text-decoration-line', 'underline'] },
    { css: ['body', '::highlight(find-match)', 'text-decoration-line', 'underline'] },
    { press: 'Shift+Enter', expect: '#find-count', text: ' of ' }, { absent: '#find-count:has-text("1 of ")' },
    { fill: ['#find-input', 'no such text'], wait: 400, expect: '#find-box.missing #find-count', text: 'No results' },
    { press: 'Escape', absent: '#find-box:visible' },
  ], { saved: { view: 'guide' } }),
  'find-options': scene(pullRequest, [
    { select: '#files td.code', press: 'ControlOrMeta+F', expect: '#find-input:focus', value: ['#find-input', '  const value1 = compute(1);'] },
    { fill: ['#find-input', 'CONST'], wait: 400, expect: '#find-count', text: ' of ' },
    { click: '#find-case', expect: '#find-case[aria-pressed=true]' }, { expect: '#find-box.missing #find-count', text: 'No results' },
    { press: 'Alt+C', expect: '#find-case[aria-pressed=false]' }, { expect: '#find-count', text: ' of ' },
    { fill: ['#find-input', 'valu'], wait: 400, expect: '#find-count', text: ' of ' },
    { click: '#find-word', expect: '#find-box.missing #find-count', text: 'No results' }, { click: '#find-word' },
    { fill: ['#find-input', 'compute\\(\\d+\\)'], wait: 400, expect: '#find-box.missing #find-count', text: 'No results' },
    { press: 'Alt+R', expect: '#find-regex[aria-pressed=true]' }, { expect: '#find-count', text: ' of ', shot: 'find-options.png' },
    { fill: ['#find-input', 'compute('], wait: 400, expect: '#find-box.missing #find-count', text: 'Invalid pattern' },
  ], { saved: { view: 'code' } }),
  // Selected code offers Comment, which opens the form on exactly the selected lines.
  'selection-comment': scene(pullRequest, [
    // One word: the form opens on its line and the word stays marked.
    { select: '.file[data-path="src/auth/user.ts"] td.code[data-line="2"] .hljs-keyword', expect: '#selection-comment:visible', shot: 'selection-word.png' },
    { press: 'Escape', absent: '#selection-comment:visible' },
    { select: '.file[data-path="src/auth/user.ts"] td.code[data-line="2"] .hljs-keyword', expect: '#selection-comment:visible' },
    { click: '#selection-comment', expect: '.file[data-path="src/auth/user.ts"] .thread.draft', text: 'New comment' }, { highlight: ['comment-span', 'const'], expect: '.thread.draft textarea[placeholder="Ask about the marked text"]', shot: 'selection-marked.png' },
    { fill: ['.thread.draft textarea', 'Why const?'] }, { click: '.thread.draft button:has-text("Ask")' },
    { click: '.file[data-path="src/auth/user.ts"] .thread.draft button:has-text("Cancel")', highlight: ['comment-span', ''] },
    // A saved comment marks its text, and marks nothing once the lines hold other text.
    { send: { state: { ...pullRequest, threads: pullRequest.threads.map((each) => each.startLine === 7 ? { ...each, columns: { start: 2, end: 4 }, marked: 'if' } : each) } }, highlight: ['comment-span', 'if'] },
    { expect: '#thread-11111111-1111-1111-1111-111111111111 > summary', text: 'Line 7 · 3-4', hover: '#thread-11111111-1111-1111-1111-111111111111 > summary', highlight: ['comment-span-hovered', 'if'], shot: 'selection-hovered.png' },
    { send: { state: { ...pullRequest, threads: pullRequest.threads.map((each) => each.startLine === 7 ? { ...each, columns: { start: 2, end: 4 }, marked: 'xx' } : each) } }, highlight: ['comment-span', ''] },
    { send: { state: pullRequest } },
    { drag: ['.file[data-path="src/auth/user.ts"] td.code[data-line="2"]', '.file[data-path="src/auth/user.ts"] td.code[data-line="4"]'], expect: '#selection-comment:visible', shot: 'selection-comment.png' },
    { click: '#selection-comment', absent: '#selection-comment:visible' }, { expect: '.file[data-path="src/auth/user.ts"] .thread.draft', text: 'New comment' },
    { expect: '.file[data-path="src/auth/user.ts"] td.code.sel[data-line="2"]' }, { expect: '.file[data-path="src/auth/user.ts"] td.code.sel[data-line="4"]' }, { absent: '.file[data-path="src/auth/user.ts"] td.code.sel[data-line="5"]' },
    // A selection across a removed and an added line spans both sides, so it offers nothing.
    { click: '.file[data-path="src/auth/user.ts"] .thread.draft button:has-text("Cancel")' },
    { drag: ['.file[data-path="src/auth/user.ts"] tr.del td.code', '.file[data-path="src/auth/user.ts"] td.code[data-line="5"]'], absent: '#selection-comment:visible' },
    // Pressing a line number picks that line for a comment.
    { click: '.file[data-path="src/auth/user.ts"] td.num.pick[data-side="new"]:text-is("2")', expect: '.file[data-path="src/auth/user.ts"] .thread.draft', text: 'New comment' },
    { expect: '.file[data-path="src/auth/user.ts"] td.code.sel[data-line="2"]' }, { absent: '.file[data-path="src/auth/user.ts"] td.code.sel[data-line="3"]' },
  ], { saved: { view: 'code' } }),
  'find-typing': scene(pullRequest, [
    { press: 'ControlOrMeta+F' },
    { fill: ['#find-input', 'comp'], wait: 400, expect: '#find-count', text: ' of ' },
    { scroll: 40 },
    { fill: ['#find-input', 'compu'], stay: '#files', wait: 400 },
    { fill: ['#find-input', 'comput'], stay: '#files', wait: 400 },
    { fill: ['#find-input', 'compute'], stay: '#files', wait: 400, shot: 'find-typing.png' },
  ], { saved: { view: 'code' } }),
  'find-scroll': scene(pullRequest, [
    { scroll: 900 },
    { press: 'ControlOrMeta+F', stay: '#files', expect: '#find-input:focus' },
    { fill: ['#find-input', 'compute(1);'], wait: 400, expect: '#find-count', text: ' of ' },
    { scroll: 900 },
    { press: 'ControlOrMeta+F', stay: '#files', expect: '#find-input:focus' },
    { press: 'Escape' },
    { press: 'ControlOrMeta+F', stay: '#files', expect: '#find-input:focus', shot: 'find-scroll.png' },
  ], { saved: { view: 'code' } }),
  search: scene(pullRequest, [
    { expect: '#file-filter:visible' }, { value: ['#file-filter', 'user'] }, { expect: '#filter-menu[aria-pressed=true]' }, { absent: '#search-toggle' }, { shot: 'search-filtered.png' },
    { click: '#filter-clear', value: ['#file-filter', ''], expect: '#filter-menu[aria-pressed=false]' },
    { click: '#head-gap', press: 't', expect: '#file-filter:focus', shot: 'search-open.png' },
  ], { saved: { view: 'code', order: 'files', filter: 'user' } }),
  toolbar: scene(pullRequest, [
    { expect: '#diff-controls #nav-toggle:visible' }, { absent: '#fold-all' }, { expect: '#code-bar #diff-controls #range:visible' }, { expect: '#code-bar #diff-controls #view-menu:visible' }, { absent: '#column-toggle' }, { absent: '#unified' }, { absent: '#split' },
    { absent: '.margin-mark' }, { expect: '#files tr.inline .thread' },
    { click: '#view-menu', absent: '.toolbar-menu .picker-row:has-text("margin")' },
    { click: '#view-menu', scroll: 900, expect: '#code-bar #view-menu:visible', shot: 'code-scrolled.png' },
    // At the end of the page the sticky list stays under the tab row.
    { scroll: 100_000, below: ['#nav-col', '#files-bar'], reachesBottom: '#nav-col' },
    { scroll: 0, click: '#view-menu', expect: '.toolbar-menu .picker-row:has-text("File list")' }, { click: '.toolbar-menu .picker-row:has-text("File list")', expect: '#files-layout.list-hidden' }, { absent: '#nav-col:visible', shot: 'list-hidden.png' },
    { click: '.toolbar-menu .picker-row:has-text("File list")', absent: '#files-layout.list-hidden' }, { expect: '#nav-col:visible' },
  ], { saved: { view: 'code', order: 'files' } }),
  'toolbar-guide': scene(pullRequest, [
    { absent: '#nav-toggle:visible' }, { expect: '#code-bar #range:visible' }, { absent: '#analyze' },
    { click: '#view-menu', expect: '.toolbar-menu .picker-row:has-text("Collapse all steps")' }, { absent: '.toolbar-menu .picker-row:has-text("File list")' },
  ], { saved: { view: 'code', order: 'guide' } }),
  'order-switch': scene(pullRequest, [
    { click: '#tab-guide', expect: '.step-wrap[data-key="g0.0"] .chapter-title', text: 'user.ts null check' },
    { expect: '#files tr:is(.context,.add,.del)', count: 78 },
    { click: '#tab-files', absent: '.step-wrap' }, { expect: '#files tr:is(.context,.add,.del)', count: 78 },
  ], { saved: { view: 'code', order: 'files' } }),
  // A chapter is two columns: its note on the left, its file's diff on the right; no severity label, no "About this file" tag, no tree.
  'guide-chapters': scene(pullRequest, [
    { expect: '.step-wrap.chapter', count: 2 }, { expect: '.chapter-meta', text: '0 of 1 viewed' }, { expect: '.chapter-title', text: 'user.ts null check' },
    { expect: '.chapter-prose', text: 'instead of throwing.' }, { expect: '.chapter-prose .line-ref', count: 1 }, { expect: '.chapter-prose .line-ref sup', text: 'L5-7' }, { css: ['#byline .ref', '', 'text-decoration-line', 'none'] }, { css: ['.chapter-prose .line-ref', '', 'background-color', 'rgba(0, 0, 0, 0)'] },
    { expect: '.chapter-code .file[data-path="src/auth/user.ts"]' }, { after: ['.step-wrap[data-key="g0.0"] .chapter-code', '.step-wrap[data-key="g0.0"] .chapter-side'] },
    { css: ['.step-wrap[data-key="g0.0"] .chapter-side', '', 'position', 'sticky'] },
    { absent: '.guide-group .sev' }, { absent: ':text("Significant")' }, { absent: ':text("About this file")' }, { absent: ':text("exactly one step")' }, { absent: '#file-nav .nav-step' },
    { expect: '.guide-intro .section-head h3', text: 'What this PR does' }, { expect: '.guide-intro .section-head button', text: 'Rebuild' },
    { expect: '.chapter.unplaced .file[data-path="README.md"]' }, { expect: '.chapter.unplaced .chapter-meta', text: '1 of 2 viewed' },
    { click: '.step-wrap[data-key="g0.0"] label.viewed input', expect: '.chapter-meta', text: '1 of 1 viewed' },
    { scrollTo: '.step-wrap[data-key="g0.1"]', shot: 'guide-chapters.png' },
  ], { saved: { view: 'code', order: 'guide' } }),
  // Hovering a phrase that cites lines lights them, and hovering a cited line lights the phrase.
  'guide-line-links': scene(pullRequest, [
    { absent: '.ref.lit' }, { absent: '.chapter-code tr.lit' },
    { hover: '.chapter-prose .line-ref', expect: '.chapter-prose .line-ref.lit' }, { expect: '.chapter-code tr.lit', count: 3 }, { shot: 'guide-line-links.png' },
    { hover: '.chapter-title', absent: '.ref.lit' }, { absent: '.chapter-code tr.lit' },
    { hover: '.step-wrap[data-key="g0.0"] td.code[data-line="6"]', expect: '.chapter-prose .line-ref.lit' }, { expect: '.chapter-code tr.lit', count: 3 },
    { hover: '.step-wrap[data-key="g0.0"] td.code[data-line="9"]', absent: '.ref.lit' },
  ], { saved: { view: 'code', order: 'guide' } }),
  // The chapter's questions and Claude's answers sit beside its note; Claude's own note is not repeated, and the Ask field opens the existing reply box.
  'guide-chapter-ask': scene(withChapterTalk, [
    { expect: '.step-wrap[data-key="g0.0"] .chapter-talk .msg', count: 2 }, { expect: '.chapter-talk', text: 'Callers already branch on a missing user' },
    { absent: '.chapter-talk :text("Returns null for empty input instead of throwing.")' }, { absent: '.chapter-talk summary:visible' },
    { absent: '.chapter-code #thread-' + noteId }, { expect: '.chapter-talk .ask-chapter', text: 'Ask about this chapter' }, { shot: 'guide-chapter-ask.png' },
    { click: '.ask-chapter', expect: '.chapter-talk textarea' }, { fill: ['.chapter-talk textarea', 'And for a missing token?'] },
    // A chapter's questions are about understanding: Ask only, no Implement.
    { expect: '.chapter-talk .composer-actions button:has-text("Ask")' }, { absent: '.chapter-talk .composer-actions button:has-text("Implement")' }, { shot: 'guide-chapter-reply.png' },
    { click: '.chapter-code #thread-11111111-1111-1111-1111-111111111111 button:has-text("Reply")', expect: '.chapter-code .composer-actions button:has-text("Implement")' },
    { click: '.chapter-talk .composer-actions button:has-text("Ask")', expect: '.chapter-talk button:has-text("Sending")' },
  ], { saved: { view: 'code', order: 'guide' } }),
  'guide-narrow': scene(withChapterTalk, [
    { expect: '.step-wrap.chapter', count: 2 }, { css: ['.step-wrap[data-key="g0.0"] .chapter-side', '', 'position', 'static'] },
    { below: ['.step-wrap[data-key="g0.0"] .chapter-code', '.step-wrap[data-key="g0.0"] .chapter-side'] }, { shot: 'guide-narrow.png' },
  ], { saved: { view: 'code', order: 'guide' }, width: 700 }),
  'guide-unbuilt': scene(withoutGuide, [
    { expect: '#tab-guide[aria-selected=true]' }, { expect: '#files .guide-intro button', text: 'Build guide' }, { expect: '#files .file', count: 4, shot: 'guide-unbuilt.png' },
  ], { saved: { view: 'code', order: 'guide' } }),
  working: scene(working, [{ expect: '.orb-avatar[role=img][aria-label]' }, { css: ['.nav-count', '', 'font-size', '11px'] }, { css: ['#filter-menu', '', 'height', '26px'], shot: 'working.png' }], { saved: { view: 'files' } }),
  // A long step shortens the chip, which stays beside Finish review.
  'working-long-step': scene({ ...working, claude: { ...working.claude, text: 'Running sed -n 225,236p src/service/classification/classifier.py' } }, [{ onScreen: '#claude-chip' }, { next: ['#claude-anchor', '#threads-toggle', 12], shot: 'working-long-step.png' }], { saved: { view: 'files' }, width: 1200 }),
  // Too narrow to fold, the header keeps its top gap when it sticks, so the title never jumps on scroll.
  'sticky-top': scene(pullRequest, [{ css: ['#files-bar', '', 'padding-top', '8px'] }, { scroll: 40, stay: '#title', shot: 'sticky-top.png' }], { saved: { view: 'files' }, width: 900 }),
  // Scrolled down, the top row folds into the tab row: tabs left, the PR's number and branch in the middle, the actions right.
  'compact-header': scene(pullRequest, [
    { absent: '#compact-ref-button:visible' }, { scroll: 20, wait: 300, fixed: '#finish-review', stayInPage: '#code-main', absent: '#compact-ref-button:visible' }, { onScreen: '#head .toolbar' }, { topmost: '#finish-review', shot: 'compact-header-20.png' }, { scroll: 40, wait: 100, fixed: '#finish-review', onScreen: '#head .toolbar' }, { topmost: '#finish-review', shot: 'compact-header-40.png' }, { below: ['#tabs-row', '#title'] }, { scroll: 600, wait: 300, fixed: '#finish-review', stayInPage: '#code-main' }, { expect: '#compact-ref-button:visible', text: '#42' }, { expect: '#compact-ref-button', text: 'fix/parser' },
    { absent: '#compact-ref-button:has-text("main")' }, { below: ['#tabs-row', '#title'] }, { level: ['#finish-review', '#tab-files'] }, { level: ['#claude-chip', '#tab-files'] }, { level: ['#compact-ref-button', '#tab-files'] },
    { after: ['#compact-ref-button', '#tab-guide'] }, { after: ['#head .toolbar', '#compact-ref-button'] }, { noScroll: true }, { reachesBottom: '#nav-col' }, { room: ['#head .toolbar', '#tabs-row', 4] }, { css: ['#head > .title-row', '', 'opacity', '0'] }, { shot: 'compact-header.png' },
    { hover: '#compact-ref-button', wait: 500 }, { expect: '#compact-ref-button .jump-tip:visible', text: 'Jump to top' }, { expect: '#compact-ref-button .jump-tip svg:visible' }, { centered: ['#compact-ref-button .jump-tip', '#compact-ref-button'] }, { below: ['#compact-ref-button .jump-tip', '#compact-ref-button'] }, { onScreen: '#compact-ref-button .jump-tip' }, { shot: 'compact-header-hover.png' },
    { scroll: 0, wait: 300, fixed: '#finish-review', stayInPage: '#code-main' }, { absent: '#compact-ref-button:visible' }, { expect: '#title:visible' },
  ], { saved: { view: 'files' } }),
  // Too narrow for tabs and actions on one row: the full header stays when scrolled.
  'compact-header-900': scene(pullRequest, [{ scroll: 600, wait: 300 }, { expect: '#title:visible' }, { absent: '#compact-ref-button:visible' }, { noScroll: true }], { saved: { view: 'files' }, width: 900 }),
  // Find opens in the middle of the diff toolbar on Files.
  'find-files': scene(pullRequest, [
    { send: { find: true }, stay: '#view-menu', expect: '#code-bar #find-box:visible #find-input:focus' }, { after: ['#find-box', '#range'] }, { after: ['#reviewed', '#find-box'] }, { level: ['#find-box', '#range'] }, { shot: 'find-files.png' },
  ], { saved: { view: 'files' } }),
  // Threads and Claude open in the same place on the right, one at a time.
  'threads-agent': scene(claudeIdle, [
    { same: ['#claude-chip', '#threads-toggle', 'width'] }, { same: ['#claude-chip', '#threads-toggle', 'height'] }, { absent: '#claude-chip.open' },
    { click: '#claude-chip', expect: '#agent-panel:visible' }, { expect: '#claude-chip.open' }, { click: '#threads-toggle', expect: '#threads-panel:visible' }, { absent: '#claude-chip.open' }, { absent: '#agent-panel:visible', shot: 'threads-agent.png' },
    { click: '#claude-chip', expect: '#agent-panel:visible' }, { absent: '#threads-panel:visible' }, { expect: '#threads-toggle[aria-pressed=false]' },
  ], { saved: { view: 'files' } }),
  // No threads: the panel says what goes there and how to start one.
  'threads-empty': scene({ ...pullRequest, threads: [], github: [] }, [
    { absent: '#threads-toggle .count' }, { click: '#threads-toggle', expect: '#threads-panel .threads-empty', text: 'No threads yet' }, { expect: '#threads-panel .threads-empty', text: 'Select lines in a diff' }, { shot: 'threads-empty.png' },
  ], { saved: { view: 'files' } }),
  // Half a laptop screen: the working chip shortens instead of pushing Finish review off the page.
  'working-768': scene(working, [{ noScroll: true, onScreen: '#claude-chip .chip-new', next: ['#claude-anchor', '#threads-toggle', 12] }, { expect: '#claude-anchor[data-tip="Reading src/api/client.ts"]', shot: 'working-768.png' }], { saved: { view: 'files' }, width: 768 }),
  // Claude's chip in the header opens and folds the agent panel, which holds the live steps, Review, Stop and new answers; folded, the panel is hidden and takes no room.
  claude: scene(claudeIdle, [
    { expect: '#head #claude-chip .chip-text', text: 'Claude' }, { absent: '#claude-chip .chip-text:has-text("Idle")' }, { expect: '#claude', text: 'Idle' }, { absent: '#claude:has-text("Claude")' }, { level: ['#claude-chip', '#finish-review'] }, { absent: '#claude-body:visible' }, { absent: '#column-toggle' }, { absent: '#claude-col' },
    { expect: '#files tr.inline #thread-11111111-1111-1111-1111-111111111111' }, { absent: '.margin-mark' },
    // The answer on screen counts as seen; the one in user.ts, below client.ts in the tree's order, stays new.
    { expect: '#claude-chip .chip-new', text: '1 new' }, { absent: '#agent-panel:visible' }, { css: ['body', '', 'padding-right', '24px'], shot: 'agent-panel-folded.png' },
    { click: '#claude-chip', expect: '#claude-body:visible #agent-feed .agent-msg[data-thread="11111111-1111-1111-1111-111111111111"]', text: 'Is this null check needed here?' }, { expect: '#agent-panel #agent-review:visible', text: 'Review' },
    // Claude starting, working, reviewing and stopping moves neither the code nor the tab row.
    // Beside the open panel, which names the step, the chip stays short.
    { send: { state: claudeWorking }, stay: '.file[data-path="src/auth/user.ts"] tr.add', expect: '#claude', text: 'Reading src/api/client.ts' }, { expect: '#claude-chip.working .chip-text', text: 'Claude' },
    { expect: '#agent-panel .step-log' }, { expect: '#agent-panel #stop-claude:visible', shot: 'claude-working.png' },
    { send: { state: claudeReviewing }, stay: '.file[data-path="src/auth/user.ts"] tr.add', expect: '#agent-review-card.review-live #claude-review .review-lanes' }, { absent: '#review-card:visible' },
    // A lane names its phase once, in its status; a bare "candidates" read like a count.
    { expect: '.review-lane:not(.orchestrator) .lane-status', text: 'Finding candidates' }, { absent: '.review-lane .lane-phase' }, { shot: 'claude-reviewing.png' },
    { send: { state: claudeIdle }, stay: '#files-bar', absent: '#stop-claude:visible' },
    // Clip, not hidden: focus moving into the menu would scroll a hidden body sideways for a frame.
    { grows: '#review-pick', expect: '.review-menu .picker-row:visible:has-text("Docs")' }, { onScreen: '.review-menu' }, { topmost: '.review-menu .picker-row:last-of-type' }, { css: ['#claude-body', '', 'overflow-x', 'clip'] }, { fill: ['#review-focus', 'the retry loop'], shot: 'review-focus.png' },
    { click: '#agent-review', absent: '#review-focus' },
    // Jumping from the feed to a thread keeps the panel open beside it.
    { click: '.agent-msg[data-thread="11111111-1111-1111-1111-111111111111"] .agent-from', expect: '#claude-body:visible' },
    { click: '#agent-fold', absent: '#agent-panel:visible' },
    { send: { state: claudeWorking }, expect: '#claude-chip.working', text: 'Reading src/api/client.ts' }, { send: { state: claudeIdle }, absent: '#claude-chip.working' },
    { click: '#claude-chip', expect: '#claude-body:visible' },
    { click: '#claude-chip', absent: '#claude-body:visible' },
    { scroll: 900, expect: '#claude-chip:visible' }, { expect: '#code-bar #view-menu:visible' },
  ], { saved: { view: 'code', order: 'files' } }),
  // A long path names the file and gives way at its folders, so the feed never scrolls sideways.
  'agent-feed-long-path': scene({ ...claudeIdle, threads: claudeIdle.threads.map((thread) => thread.id === '22222222-2222-2222-2222-222222222222' ? { ...thread, location: 'services/release-management/testsuite/services/release_service/signoff.py:233' } : thread) }, [
    { expect: '.agent-msg[data-thread="22222222-2222-2222-2222-222222222222"] .agent-from', text: 'signoff.py:233' }, { noScroll: '#agent-feed' },
    { inside: ['.agent-msg[data-thread="22222222-2222-2222-2222-222222222222"] .agent-from-file', '#agent-feed'], shot: 'agent-feed-long-path.png' },
  ], { saved: { view: 'code', order: 'files' }, agentPanel: true }),
  // The feed holds every thread's messages in time order, naming a message's line when the one before came from another thread; a whole-PR question names none.
  // The box asks about the whole PR, or replies in the thread a click on a message picks; the extension's done empties it.
  'agent-feed': scene(withWholePullRequestQuestion, [
    { expect: '#agent-feed .agent-msg', count: 7 }, { expect: '.agent-msg[data-thread="22222222-2222-2222-2222-222222222222"] .agent-from', text: 'on src/auth/user.ts:12' },
    { absent: '.agent-msg[data-thread="55555555-5555-5555-5555-555555555555"] .agent-from' }, { expect: '#agent-scope', text: 'Whole PR' },
    { fill: ['#agent-box textarea', 'Why a new cache here?'] }, { click: '#agent-box button.agent', expect: '#agent-box button.agent', text: 'Sending…' },
    { send: { done: 'agent-message' }, value: ['#agent-box textarea', ''] }, { expect: '#agent-box button.agent', text: 'Ask' },
    { click: '.agent-msg[data-thread="33333333-3333-3333-3333-333333333333"] .msg-text', expect: '#agent-scope', text: 'src/api/client.ts:8' }, { expect: '.agent-msg.picked[data-thread="33333333-3333-3333-3333-333333333333"]' },
    { fill: ['#agent-box textarea', 'Use a backoff'], shot: 'agent-feed.png' }, { click: '#agent-box button.agent-outline', expect: '#agent-box button.agent', text: 'Sending…' },
    { send: { done: 'agent-message' }, value: ['#agent-box textarea', ''] },
    // The scope's tip opens above it, as below it would run off the window's bottom.
    { hover: '#agent-scope', wait: 500, css: ['#agent-scope', '::after', 'top', '-30px'], shot: 'agent-scope-tip.png' },
    { click: '#agent-scope', expect: '#agent-scope', text: 'Whole PR' }, { absent: '.agent-msg.picked' },
  ], { saved: { view: 'code', order: 'files' }, agentPanel: true }),
  // The head's ··· menu holds Retry while Claude skipped comments and Stop while it works, and hides when neither applies.
  'agent-more': scene(claudeIdle, [
    { absent: '#agent-more:visible' },
    { send: { state: { ...claudeIdle, claude: { ...claudeIdle.claude, text: 'Claude skipped 2', retry: true } } }, click: '#agent-more', expect: '.agent-more-menu', text: 'Retry' }, { absent: '.agent-more-menu :text("Stop")' },
    { press: 'Escape', absent: '.agent-more-menu' }, { send: { state: claudeWorking }, click: '#agent-more', expect: '.agent-more-menu', text: 'Stop' }, { shot: 'agent-more.png' },
  ], { saved: { view: 'code', order: 'files' }, agentPanel: true }),
  // Local changes have no PR to ask about, so the box waits for a picked thread.
  'agent-box-local': scene(local, [
    { expect: '#agent-box textarea:disabled' }, { expect: '#agent-scope', text: 'No thread picked' },
    { click: '#agent-feed .agent-msg .msg-text', expect: '#agent-box textarea:enabled' },
  ], { agentPanel: true }),
  // Open, the panel sits beside the page, whose header and files fit the width left; on a narrow page it opens over the page.
  'agent-panel': scene(claudeIdle, [
    { expect: '#claude-body:visible .claude-head' }, { after: ['#agent-panel', '#page-menu-button'] }, { after: ['#agent-panel', '.file[data-path="src/api/client.ts"]'] }, { same: ['#agent-panel', 'body', 'background-color'], shot: 'agent-panel.png' },
    // A long working step makes the header's widest; it still ends before the panel.
    { send: { state: claudeWorking }, expect: '#claude-chip.working' }, { after: ['#agent-panel', '#page-menu-button'], shot: 'agent-panel-working.png' },
  ], { saved: { view: 'code', order: 'files' }, agentPanel: true }),
  // The panel's review card: stages fit one line with only the current one named, reviewers that never started share a line, and the head holds Rerun, the reviewer menu, fold and dismiss.
  'agent-review-stopped': scene(reviewStopped, [
    { expect: '#agent-review-card.review-live:visible .strip .title', text: 'Stopped' }, { expect: '#claude-review .review-stages' },
    { tallest: ['#claude-review .review-stages', 22] }, { inside: ['#claude-review .review-stages', '#agent-review-card'] }, { expect: '.review-stages .stage-label:visible', count: 1, text: 'Select' },
    { css: ['.review-stages li:nth-child(2)', '', 'border-top-style', 'none'] },
    { expect: '.review-lane:not(.orchestrator)', count: 2 }, { css: ['.review-lane:not(.orchestrator)', '', 'border-top-style', 'none'] }, { css: ['.lane-items li:nth-child(2)', '', 'border-top-style', 'none'] },
    { expect: '.lane-unstarted', text: 'Did not run: Design, Performance, Tests, Docs' },
    { tallest: ['#agent-review-card>.strip', 34] }, { level: ['#agent-review', '#review-drop'] }, { level: ['#review-fold', '#review-drop'] },
    { inside: ['#agent-review-card>.strip', '#agent-review-card'] }, { shot: 'agent-review-stopped.png' },
    { click: '#review-fold', absent: '#claude-review:visible' }, { expect: '#review-fold[aria-expanded=false]' }, { css: ['#agent-review-card', '', 'padding-bottom', '0px'] }, { shot: 'agent-review-folded.png' },
    { click: '#review-fold', expect: '#claude-review:visible .review-lanes' },
    { click: '#review-drop' }, { send: { state: claudeIdle }, expect: '#agent-review', text: 'Review' }, { absent: '#review-drop' }, { absent: '#review-fold' },
    { tallest: ['#agent-review-card', 40] }, { css: ['#agent-review-card>.strip', '', 'border-bottom-style', 'none'] }, { shot: 'agent-review-idle.png' },
  ], { saved: { view: 'code', order: 'files' }, agentPanel: true }),
  // A narrow page starts with the panel folded though wide pages show it open; opened, it lies over the page until Escape or a click on the page.
  'agent-panel-narrow': scene(claudeIdle, [
    { absent: '#agent-panel:visible' }, { css: ['body', '', 'padding-right', '24px'] },
    { click: '#claude-chip', expect: '#claude-body:visible .claude-head' }, { css: ['body', '', 'padding-right', '24px'], shot: 'agent-panel-narrow.png' },
    { click: '#tab-files', absent: '#claude-body:visible' },
    { click: '#claude-chip', expect: '#claude-body:visible' }, { press: 'Escape', absent: '#claude-body:visible' },
  ], { saved: { view: 'code', order: 'files' }, agentPanel: true, width: 760 }),
  // Claude working on a thread off screen, below or above, moves nothing on screen.
  claudeScrolled: scene(claudeIdle, [
    { scrollTo: '.file[data-path="src/api/client.ts"]', wait: 400 },
    { send: { state: threadWorking(1) }, stay: '.file[data-path="src/api/client.ts"]' },
    { send: { state: threadWorking(3) }, stay: '.file[data-path="src/api/client.ts"]' },
    { send: { state: threadWorking(2) }, stay: '.file[data-path="src/api/client.ts"]' },
    { send: { state: claudeIdle }, stay: '.file[data-path="src/api/client.ts"]' },
  ], { saved: { view: 'code', order: 'files' } }),
  claudeAbove: scene(claudeIdle, [
    { scrollTo: '.file[data-path="src/auth/user.ts"]', wait: 400 },
    { send: { state: threadWorking(1, 'src/api/client.ts') }, stay: '.file[data-path="src/auth/user.ts"]' },
    { send: { state: threadWorking(3, 'src/api/client.ts') }, stay: '.file[data-path="src/auth/user.ts"]' },
    { send: { state: threadWorking(2, 'src/api/client.ts') }, stay: '.file[data-path="src/auth/user.ts"]' },
    { send: { state: claudeIdle }, stay: '.file[data-path="src/auth/user.ts"]' },
  ], { saved: { view: 'code', order: 'files' } }),
  // The answer toast and the activity box above the tabs are gone; Overview shows Claude in the chip.
  overviewChip: scene(working, [{ absent: '#answers' }, { absent: '.claude-box' }, { expect: '#claude-chip.working:visible' }], { saved: { view: 'overview' } }),
  // Half of a 1440 px window, as with two pages side by side.
  // Below 900 px the header drops "+24 −8" and the status words (the dots stay, the words show on hover); below 760 the branches wrap under the title. Title, chip and buttons keep their size.
  narrow: scene(pullRequest, [{ level: ['#title', '#finish-review'], shot: 'narrow.png' },
    { expect: '#byline:visible', text: 'fix/parser' }, { below: ['#byline', '#title'] }, { absent: '#facts:visible' }, { absent: '#head-gap:visible' }, { absent: '#head .head-status .label:visible' },
    { inside: ['#page-menu-button', '#files-bar'] }, { inside: ['#tabs-row', '#tabs-row'] }, { expect: '#reviewed .ring:visible' }, { expect: '#reviewed', text: '1 / 4 viewed' },
    // A long step shortens the chip instead of breaking the row.
    { send: { state: working }, stay: '#tabs-row', level: ['#title', '#claude-chip'] }, { level: ['#title', '#finish-review'] },
    { tallest: ['#finish-review', 26] }, { tallest: ['#claude-chip', 26] }, { after: ['#claude-chip', '#title'], shot: 'narrow-working.png' }], { saved: { view: 'files' }, width: 700, height: 900 }),
  // The author's ready PR has Merge too: a long Claude step must shorten its chip instead of breaking the row.
  // 740 px leaves the page 700 px beside the folded agent panel.
  'narrow-ready': scene({ ...readyMerge, claude: working.claude }, [
    { expect: '#merge-head:visible.primary' }, { level: ['#title', '#finish-review'] }, { level: ['#title', '#merge-head'] }, { level: ['#title', '#claude-chip'] }, { tallest: ['#merge-head', 26] }, { after: ['#claude-chip', '#merge-head'] }, { after: ['#finish-review', '#merge-head'], shot: 'narrow-ready.png' },
  ], { saved: { view: 'files' }, width: 740, height: 600 }),
  'find-narrow': scene(pullRequest, [
    { send: { find: true }, expect: '#find-box:visible' }, { fill: ['#find-input', 'compute(1);'], wait: 400 },
    { after: ['#find-box', '#tab-conversation'] }, { after: ['#claude-anchor', '#bar-review'] }, { inside: ['#find-box', '#find-box'] }, { tallest: ['#files-bar', 180], shot: 'find-narrow.png' },
  ], { saved: { view: 'code' }, width: 600 }),
  'local-find': scene(local, [{ press: 'ControlOrMeta+F', stay: '#view-menu', expect: '#code-bar #find-box:visible #find-input:focus' }, { after: ['#find-box', '#range'] }, { after: ['#reviewed', '#find-box'] }, { tallest: ['#find-box', 28], shot: 'local-find.png' }]),
  // A folder outside Git names no branch and offers no code review.
  'local-plain': scene({ ...local, headBranch: '' }, [
    { expect: '#byline', text: 'Files in this folder, outside Git' }, { absent: '#byline .branch-ref' }, { click: '#claude-chip', expect: '#claude-body:visible' }, { absent: '#agent-review-card:visible', shot: 'local-plain.png' },
  ]),
  local: scene(local, [
    // One header row: the page, its branch, how many files, then Claude and More; Files is the only tab.
    { expect: '#head #title', text: 'Local changes' }, { expect: '#head #byline', text: 'on feat/parser' }, { expect: '#head #facts', text: '4 files' }, { expect: '#head #claude-chip:visible' }, { expect: '#head #page-menu-button:visible' },
    { after: ['#claude-chip', '#facts'] }, { level: ['#title', '#claude-chip'] },
    { absent: '#tab-guide:visible' }, { absent: '#tab-conversation:visible' }, { expect: '#tab-files:visible', text: 'Files' }, { absent: '#finish-review:visible' }, { absent: '#panel-overview:visible' }, { absent: '#push-split:visible' }, { absent: '#status-button:visible' },
    { expect: '#panel-files:visible .file', count: 4 }, { click: '#threads-toggle', expect: '#threads-panel .nav-name', text: 'Null check in parseUser' }, { click: '#threads-close' },
    { shot: 'local.png' }, { click: '#page-menu-button', expect: '#page-menu #refresh', text: 'Refresh' }, { absent: '#page-menu #pr' }, { absent: '#page-menu #terminal' },
    { click: '#claude-chip', expect: '#claude-body:visible' },
  ]),
  'local-saved-overview': scene(local, [{ expect: '#panel-files:visible .file', count: 4 }, { absent: '#panel-overview:visible' }, { absent: '#tab-conversation:visible' }, { absent: '#tab-guide:visible' }], { saved: { view: 'overview' }, width: 700 }),
  // The connect menu inside Claude's menu opens leftward when it would run past the window's right edge.
  'local-connect-menu': scene({ ...local, claude: { ...local.claude, link: { delivering: true, terminal: true } } }, [
    { click: '#claude-chip', expect: '#claude-body:visible' }, { click: '#connect', expect: '.connect-menu:visible' },
    { inside: ['.connect-menu', 'body'], shot: 'local-connect-menu.png' },
  ], { width: 800 }),
  // An HTML preview sits on a white page like a browser's, with no help line, and its comment cards stay stacked when one grows in place.
  'html-margin': { state: htmlThreads, messages: [{ state: htmlThreads }, { files: [statusFile], selection: { range: { kind: 'all' }, whitespace: false }, atHead: true },
    { preview: { path: statusFile.path, kind: 'html', html: statusPreview, marker: 'lr-frame-fixture' } }],
  saved: { view: 'files', previewing: [statusFile.path] }, width: 1100, height: 900, steps: [
    { scrollTo: '.html-split', expect: '.html-margin > .thread', count: 2, wait: 600, css: ['.html-preview', '', 'background-color', 'rgb(255, 255, 255)'], absent: '.preview-note' },
    // The preview's threads show only in its margin, not again with the file's other threads.
    { expect: '#files details.thread', count: 2 },
    // Threads are numbered pins beside the page; a card opens over the page from its pin, on hover or after a click.
    { expect: '.html-margin > .pin', count: 2 }, { absent: '.html-margin > .thread:visible' }, { expect: '.html-margin > .pin:first-of-type', text: '1' },
    { below: ['.html-margin > .pin[data-anchor="h2222222-2222-2222-2222-222222222222"]', '.html-margin > .pin[data-anchor="h1111111-1111-1111-1111-111111111111"]'] },
    { hover: '.html-margin > .pin[data-anchor="h2222222-2222-2222-2222-222222222222"]', expect: '.html-margin > .thread[data-anchor="h2222222-2222-2222-2222-222222222222"]:visible' },
    { click: '.html-margin > .pin[data-anchor="h1111111-1111-1111-1111-111111111111"]', expect: '.html-margin > .pin.open' }, { hover: '#file-filter' },
    { expect: '.html-margin > .thread[data-anchor="h1111111-1111-1111-1111-111111111111"]:visible' }, { after: ['.html-margin > .pin[data-anchor="h1111111-1111-1111-1111-111111111111"]', '.html-margin > .thread[data-anchor="h1111111-1111-1111-1111-111111111111"]'] }, { expect: '.html-margin > .pin[data-anchor="h2222222-2222-2222-2222-222222222222"]:visible' }, { shot: 'html-margin.png' },
  ] },
  // A thread Claude works on offers its terminal when the conversation runs in one.
  'thread-terminal': { state: readme, messages: [{ state: readme }, { files: [retryFile], selection: { range: { kind: 'all' }, whitespace: false }, atHead: true }],
    saved: { view: 'files' }, width: 1100, height: 900, steps: [
      { scrollTo: '.claude-live', expect: '.claude-live .show-terminal' }, { level: ['.claude-live .show-terminal', '.claude-live .step:last-child .time'], shot: 'thread-terminal.png' },
      { send: { state: { ...readme, claude: { ...readme.claude, link: { delivering: true, terminal: false } } } }, absent: '.claude-live .show-terminal' },
    ] },
  // A connected conversation shows its context size; starting fresh or compacting stays in its terminal.
  'local-context': scene({ ...local, claude: { ...local.claude, context: { tokens: 48_200 }, link: { delivering: true, terminal: true } } }, [
    { click: '#claude-chip', expect: '#agent-panel #context:visible', text: '48k tokens' },
    { click: '#context', expect: '.context-menu', text: 'tokens after the last run', shot: 'local-context.png' }, { absent: '.context-menu .connect-row' },
  ], { width: 1000 }),
  // Hovering a code block in an answer shows Copy at its top right; it copies the code only.
  'code-copy': scene({ ...local, threads: local.threads.map((each) => ({ ...each, messages: [...each.messages, { author: 'claude' as const, createdAt: ago(1),
    html: '<p>Guard it:</p><pre><code><span class="hljs-keyword">if</span> (!input) <span class="hljs-keyword">return</span> undefined;\nreturn parse(input);</code></pre>' }] })) }, [
    { center: '.msg-text pre' }, { hover: '.msg-text pre', expect: '.code-copy:visible' }, { inside: ['.code-copy', '.msg-text pre'], shot: 'code-copy.png' },
    { click: '.code-copy', expect: '.code-copy.copied' }, { expect: 'body[data-copied="if (!input) return undefined;\\a return parse(input);"]' },
    { hover: '.file-head', absent: '.code-copy:visible' },
  ], { width: 1000 }),
  // Claude's file references link to files on the page: hover previews the lines, a click jumps there; other files stay plain code.
  'code-refs': scene({ ...local, threads: local.threads.map((each) => ({ ...each, messages: [...each.messages, { author: 'claude' as const, createdAt: ago(1),
    html: '<p>See <code class="code-ref" data-ref="src/api/client.ts:6">src/api/client.ts:6</code>, <code class="code-ref" data-ref="token.ts:5-6">token.ts:5-6</code> and <code class="code-ref" data-ref="src/other.ts:3">src/other.ts:3</code>.</p>' }] })) }, [
    { center: '.msg-text code.code-ref' }, { expect: '#files .msg-text code.code-ref.linked', count: 2 }, { absent: '.msg-text code.code-ref.linked[data-ref="src/other.ts:3"]' },
    { hover: '.msg-text code[data-ref="token.ts:5-6"]', expect: '.ref-preview:popover-open', text: 'src/auth/token.ts:5-6' },
    { expect: '.ref-preview tr.picked', count: 2 }, { tallest: ['.ref-preview td.ref-num', 20], shot: 'code-refs.png' },
    { click: '.msg-text code[data-ref="src/api/client.ts:6"]', absent: '.ref-preview:popover-open' },
    { expect: '.file[data-path="src/api/client.ts"] tr.ref-flash td.code[data-line="6"]', shot: 'code-refs-jump.png' },
  ], { width: 1000 }),
  'local-header-chip': scene(local, [{ expect: '#head #claude-chip:visible' }]),
  // Claude merged GitHub's new commits with local edits: Undo stays under other notices until clicked.
  syncUndo: scene({ ...pullRequest, syncUndo: syncUndoText }, [
    { expect: '#notice', text: syncUndoText, shot: 'sync-undo.png' },
    { send: { notice: { text: 'Refreshed.' } }, expect: '#notice', text: 'Refreshed.' },
    { wait: 4500, expect: '#notice', text: syncUndoText },
    { click: '#notice button:not(.icon-button)', absent: '#notice span' },
  ], { saved: { view: 'files' } }),
  // Claude could not merge on its own: its question shows above the tabs, and the notice's Show brings it into view.
  syncQuestion: scene({ ...pullRequest, syncQuestion: syncQuestionHtml }, [
    { send: { notice: { text: 'Claude needs your input to sync.', show: 'sync-question' } }, expect: '#notice', text: 'Claude needs your input to sync.' },
    { expect: '#sync-ask:not([hidden]) #sync-reply', text: 'Should the doubled delay apply to' },
    { click: '#notice button', absent: '#notice span', shot: 'sync-question.png' },
    { click: '#sync-cancel', absent: '#sync-reply' }, { css: ['#sync-ask', '', 'display', 'none'] },
  ], { saved: { view: 'overview' } }),
  // The page shows before GitHub sends the conversation; Merge waits for its merge state.
  conversationLoading: scene(withoutConversation, [
    { expect: '#merge[disabled]', shot: 'conversation-loading.png' },
    { send: { state: pullRequest }, absent: '#merge[disabled]' },
  ], { saved: { view: 'overview' } }),
  // The page shows before GitHub sends the details and threads; pulsing bars hold their places and review and merge wait.
  detailsLoading: scene(withoutDetails, [
    { expect: '#body .skeleton' }, { expect: '#reviewers .skeleton' }, { expect: '#merge-status .skeleton' },
    { expect: '#merge[disabled]' }, { expect: 'textarea#review[disabled]' }, { absent: '#finish-review:visible', shot: 'details-loading.png' },
    { send: { state: pullRequest }, absent: '.skeleton' }, { absent: 'textarea#review[disabled]' },
  ], { saved: { view: 'overview' } }),
  // The page shows before GitHub sends its file list; the viewed count pulses and the files wait for GitHub's Viewed marks.
  listLoading: { state: listPending, messages: [{ state: listPending }, filesMessage],
    saved: { view: 'files' }, steps: [
      { expect: '#reviewed .skeleton' }, { absent: '#files .file', shot: 'list-loading.png' },
      { send: { state: pullRequest }, expect: '#files .file' }, { absent: '#reviewed .skeleton' },
    ] },
  // Files show before their syntax colors; the colors come in batches and fill in the drawn lines.
  colorsLater: { state: pullRequest, messages: [{ state: pullRequest }, { ...filesMessage, files: uncolored }], saved: { view: 'files' }, steps: [
    { scrollTo: '#files', absent: '#files td.code span', shot: 'colors-later.png' },
    { send: { colors: files.slice(0, 2) }, expect: '.file[data-path="src/auth/token.ts"] td.code .hljs-keyword' }, { absent: '.file[data-path="src/api/client.ts"] td.code span' },
    { send: { colors: files.slice(2) }, expect: '.file[data-path="src/api/client.ts"] td.code .hljs-keyword', shot: 'colors-arrived.png' },
  ] },
  // Split view swaps the colors into both sides.
  colorsLaterSplit: { state: pullRequest, messages: [{ state: pullRequest }, { ...filesMessage, files: uncolored }], saved: { view: 'files', layout: 'split' }, steps: [
    { scrollTo: '#files', absent: '#files td.code span' },
    { send: { colors: files }, expect: '.file[data-path="src/auth/user.ts"] td.code.del .hljs-keyword' },
    { expect: '.file[data-path="src/auth/user.ts"] td.code.add .hljs-keyword', shot: 'colors-split.png' },
  ] },
  // A large PR shows its first screen at once and draws the other diffs over the next frames; a folded file draws none.
  drawnOverFrames: { state: pullRequest, messages: [{ state: pullRequest }], saved: { view: 'files' }, steps: [
    { send: { ...filesMessage, files: manyFiles }, wait: 60, expect: '.file[data-path="src/many/file000.ts"] table', absent: '.file[data-path="src/many/file299.ts"] table' },
    { expect: '.file[data-path="src/many/file299.ts"] .file-head' },
    // Jumping to a file that still waits draws it right away.
    { scrollTo: '.file[data-path="src/many/file250.ts"]', wait: 60, expect: '.file[data-path="src/many/file250.ts"] table', absent: '.file[data-path="src/many/file299.ts"] table', shot: 'drawn-over-frames.png' },
    { wait: 5000, expect: '.file[data-path="src/many/file299.ts"] table', absent: '.file[data-path="src/many/file001.ts"] table' },
  ] },
  // A PR without a worktree shows from its summary while the worktree is made, before the page loads in the same tab.
  opening: { state: opening, messages: [], saved: { view: 'overview' }, steps: [{ expect: '#reviewed .skeleton', shot: 'opening.png' }] },
  openingFiles: { state: opening, messages: [], saved: { view: 'files' }, steps: [{ expect: '#files', text: 'Loading changes…', shot: 'opening-files.png' }] },
  // Linked changes waits for an actual PR.
  linkedLoading: scene(withoutLinked, [
    { absent: '#linked:visible', shot: 'linked-loading.png' },
    { send: { state: { ...withoutLinked, linked: [] } }, absent: '#linked .skeleton' }, { absent: '#linked:visible' },
  ], { saved: { view: 'overview' } }),
  readme: { state: readme, messages: [{ state: readme }, { files: [retryFile], selection: { range: { kind: 'all' }, whitespace: false }, atHead: true }],
    saved: { view: 'files', composer: { path: 'src/retry.ts', side: 'new', start: 16, end: 16, text: 'Keep the fixed delay for now, the backend rate limits retries.' } },
    width: 1100, height: 900, steps: [{ scrollTo: '#files', shot: 'readme.png' }] },
  companion: { state: companion, messages: [{ state: companion }, { files: [retryFile], selection: { range: { kind: 'all' }, whitespace: false }, atHead: true }],
    saved: { view: 'files' }, width: 1100, height: 1100, steps: [
      { expect: 'canvas.orb.step[data-motion="reading"]' }, { expect: 'canvas.orb.step[data-motion="editing"]' }, { expect: 'canvas.orb.step[data-motion="thinking"]' },
      { expect: 'canvas.orb.step[data-motion="waiting"]' }, { scrollTo: '#files', wait: 600, shot: 'companion.png' },
    ] },
  hover: scene(pullRequest, [
    { click: '#threads-toggle' }, { scrollTo: '#files', hover: '#threads-panel .nav-thread', wait: 600, shot: 'hover-nav.png' },
    { hover: '#files', wait: 300, shot: 'hover-gone.png' },
  ], { saved: { view: 'files' } }),
  // A Local thread Claude is still working on has no status yet, so its head shows the kind alone.
  freshThread: { ...filesTabScene(1280), state: freshThreadState, messages: [{ state: freshThreadState }, { ...filesMessage, files: filesTabFiles }], steps: [
    { center: '#thread-bbbbbbbb-2222-2222-2222-222222222222' }, { expect: '#thread-bbbbbbbb-2222-2222-2222-222222222222 > summary .source', text: 'Local' },
    { absent: '#thread-bbbbbbbb-2222-2222-2222-222222222222 > summary .state' }, { shot: 'fresh-thread.png' },
  ] },
  // Once a card is open, the next thread's card shows at once; leaving the list closes it after a short pause.
  navThreadSlide: { ...filesTabScene(1280), steps: [
    { click: '#threads-toggle' }, { click: '.threads-filters button:has-text("All")' },
    { hover: '#threads-panel li:nth-child(1) .nav-thread', wait: 600, expect: '.thread-hover:popover-open .where', text: 'src/api/client.ts:8' },
    // Beside the panel the card opens to its left, so it never covers the other threads.
    { after: ['#threads-panel', '.thread-hover'] },
    { hover: '#threads-panel li:nth-child(2) .nav-thread', wait: 50, expect: '.thread-hover:popover-open .where', text: 'src/auth/user.ts:7', shot: 'nav-thread-slide.png' }, { same: ['.thread-hover .source', '#threads-panel .nav-thread.local:not(.resolved) .nav-kind', 'color'] },
    { hover: '#threads-panel li:nth-child(3) .nav-thread', wait: 50, expect: '.thread-hover:popover-open .where', text: 'src/auth/user.ts:9' },
    { hover: '#threads-panel li:last-child .nav-thread.resolved', wait: 50, expect: '.thread-hover.resolved:popover-open' }, { same: ['.thread-hover .source', '#threads-panel .nav-thread.resolved .nav-kind', 'color'] },
    { hover: '#file-filter', wait: 50, expect: '.thread-hover:popover-open' },
    { wait: 300, absent: '.thread-hover:popover-open' },
  ] },
  hoverCard: scene(pullRequest, [{ click: '#threads-toggle' }, { hover: '#threads-panel .nav-thread', wait: 600, expect: '.thread-hover:popover-open', shot: 'hover-card.png' }, { after: ['#threads-panel', '.thread-hover'] }, { expect: '#guide-count', text: '2' }], { saved: { view: 'files' } }),
  // An open thread folds when resolved.
  resolveFold: scene(pullRequest, [
    { expect: '#thread-11111111-1111-1111-1111-111111111111[open]' },
    { click: '#thread-11111111-1111-1111-1111-111111111111 button:has-text("Resolve")' },
    { send: { state: { ...pullRequest, threads: pullRequest.threads.map((each) => each.id.startsWith('1111') ? { ...each, resolved: true, status: 'Resolved' } : each) } },
      absent: '#thread-11111111-1111-1111-1111-111111111111[open]', shot: 'resolve-fold.png' },
  ], { saved: { view: 'files' } }),
  get pending() { return reviewingScenes['pending']!; },
  get finishReview() { return reviewingScenes['finishReview']!; },
  // Authors can only comment.
  finishAuthor: scene(pullRequest, [
    { click: '#finish-review', expect: '#author-note:visible', absent: '#verdicts:visible' },
    { expect: '#submit-review', text: 'Submit comment', shot: 'finish-author.png' },
  ], { saved: { view: 'code' } }),
  get since() { return reviewingScenes['since']!; },
  get drafting() { return reviewingScenes['drafting']!; },
  get 'message-model'() { return reviewingScenes['message-model']!; },
  get 'ui-font-size'() { return reviewingScenes['ui-font-size']!; },
  get 'ui-font-size-guide'() { return reviewingScenes['ui-font-size-guide']!; },
  get submitted() { return reviewingScenes['submitted']!; },
  get githubMarkup() { return reviewingScenes['githubMarkup']!; },
  get stale() { return reviewingScenes['stale']!; },
  get 'review-clear'() { return reviewingScenes['review-clear']!; },
  get 'review-usage'() { return reviewingScenes['review-usage']!; },
  get 'review-recheck'() { return reviewingScenes['review-recheck']!; },
  get previewRefresh() { return reviewingScenes['previewRefresh']!; },
};

const pendingMessage = (id: string, body: string): GitHubMessage => ({
  id, author: 'octo', avatarUrl: '', pending: true, html: `<p>${body}</p>`, body, canDelete: true, canEdit: true, canHide: false, canReact: false, edited: false, reactions: [], createdAt: ago(4),
});
type GitHubMessage = NonNullable<OverviewState['github']>[number]['messages'][number];

const finding = thread('55555555-5555-5555-5555-555555555555', 'src/auth/token.ts', 9, 'Refresh skips expired tokens', 40);

/** A reviewer's PR with a pending review, new commits since their last review and an open code review finding. */
export const reviewing: OverviewState = {
  ...pullRequest,
  threads: [...pullRequest.threads, { ...finding, origin: 'review', finding: { reviewers: ['correctness'], severity: 'high', evidence: 'tested' } }],
  github: [
    { id: 'g1', location: 'src/auth/user.ts:6', text: 'Return early here?', status: 'Pending', url: '', path: 'src/auth/user.ts', side: 'new', startLine: 6, endLine: 6, outdated: false, resolved: false, pending: true,
      messages: [pendingMessage('m1', 'Return early here instead of nesting?')] },
    { id: 'g2', location: 'src/api/client.ts:9', text: 'Cap the retries', status: 'Pending', url: '', path: 'src/api/client.ts', side: 'new', startLine: 9, endLine: 9, outdated: false, resolved: false, pending: true,
      messages: [pendingMessage('m2', 'Cap the retries at three so a dead server does not hang the client.')] },
  ],
  details: { ...pullRequest.details!, viewerIsAuthor: false, pendingComments: 2 },
  conversation: {
    ...pullRequest.conversation!,
    viewerLogin: 'alice',
    lastReviewedCommit: 'a'.repeat(40),
    timeline: [
      ...pullRequest.conversation!.timeline,
      { kind: 'commit', id: 'c2', oid: 'b'.repeat(40), headline: 'fix(api): retry on timeout', message: '', author: 'octo', avatarUrl: '', createdAt: ago(90), checks: 'success' },
      { kind: 'commit', id: 'c3', oid: 'c'.repeat(40), headline: 'test(api): cover the retry cap', message: '', author: 'octo', avatarUrl: '', createdAt: ago(30), checks: 'success' },
    ],
  },
  review: {
    running: false, picked: ['correctness'],
    result: { createdAt: ago(40), ran: ['correctness'], skipped: [], candidates: 3, dropped: [],
      findings: [{ threadId: finding.id, title: 'Refresh skips expired tokens', severity: 'high', evidence: 'tested', reviewers: ['correctness'], path: 'src/auth/token.ts', startLine: 9 }] },
  },
  unpushed: [],
};

/** The same PR right after the reviewer submitted its two comments as a review without a summary. */
const submitted: OverviewState = {
  ...reviewing,
  github: reviewing.github!.map((thread) => ({ ...thread, status: 'Open', pending: false, messages: thread.messages.map((entry) => ({ ...entry, pending: false })) })),
  details: { ...reviewing.details!, pendingComments: 0 },
  conversation: {
    ...reviewing.conversation!,
    timeline: [...reviewing.conversation!.timeline, { kind: 'review', id: 'r1', author: 'alice', avatarUrl: '', createdAt: ago(1), bodyHtml: '', body: '', state: 'commented', comments: ['m1', 'm2'],
      canEdit: true, canDelete: false, canHide: false, canReact: true, edited: false, reactions: [] }],
  },
};

/** A GitHub comment as GitHub renders it: a highlighted Python block and a suggested change. */
const pendingLag: OverviewState = { ...reviewing, details: { ...reviewing.details!, pendingComments: 5 } };

const githubMarkup: OverviewState = {
  ...submitted,
  conversation: {
    ...submitted.conversation!,
    timeline: [...submitted.conversation!.timeline, { kind: 'comment', id: 'k2', author: 'alice', avatarUrl: '', createdAt: ago(1), body: '',
      bodyHtml: githubCodeHtml('<div class="highlight highlight-source-python notranslate position-relative overflow-auto" dir="auto"><pre class="notranslate"><span class="pl-k">def</span> <span class="pl-en">read</span>(<span class="pl-s1">ctx</span>):\n    <span class="pl-k">return</span> <span class="pl-s1">ctx</span>.<span class="pl-c1">read_result</span>(<span class="pl-s">"request"</span>)  <span class="pl-c"># cached</span></pre></div>'
        + '<div class="my-2 border rounded-2 js-suggested-changes-blob diff-view js-check-hidden-unicode"><div class="f6 p-2 lh-condensed border-bottom d-flex"><div class="flex-auto flex-items-center color-fg-muted">Suggested change</div></div>'
        + '<div itemprop="text" class="blob-wrapper data file"><table class="d-table tab-size mb-0 width-full"><tbody>'
        + '<tr class="border-0"><td class="blob-num blob-num-deletion blob-num-hidden" data-line-number="·"></td><td class="border-0 px-2 py-1 blob-code-inner blob-code-deletion js-blob-code-deletion blob-code-marker-deletion">    ``inputs`` are readable by name like a stage result.</td></tr>'
        + '<tr class="border-0"><td class="blob-num blob-num-addition blob-num-hidden" data-line-number="·"></td><td class="border-0 px-2 py-1 blob-code-inner blob-code-addition js-blob-code-addition blob-code-marker-addition">    ``inputs`` are objects the caller passes to the rules besides the values.</td></tr>'
        + '</tbody></table></div></div>', 'src/rules.py'),
      canEdit: false, canDelete: false, canHide: false, canReact: true, edited: false, reactions: [] }],
  },
};

const reviewUsage: OverviewState = { ...reviewing, review: { ...reviewing.review!, result: { ...reviewing.review!.result!, usage: {
  durationMs: 192_000, cost: 0.84, turns: 23, models: [{ model: 'claude-opus-5-5', input: 41_200, output: 6_300, cacheRead: 812_000, cacheWrite: 54_000, cost: 0.84 }], agents: [{ agent: 'correctness', cost: 0.84 }],
} } } };

export const reviewingScenes: Readonly<Record<string, Scene>> = {
  // Clear asks under its button, then the card goes once the extension sends the cleared state.
  'review-clear': { state: reviewing, messages: [{ state: reviewing }, filesMessage], saved: { view: 'files' }, width: 1100, steps: [
    { scrollTo: '#review-card', expect: '#review-card summary #review-clear' },
    { click: '#review-clear', expect: '.ask-menu .ask-text', text: 'Findings nobody answered are archived', shot: 'review-clear.png' },
    { click: '.ask-menu button:has-text("Cancel")', absent: '.ask-menu' }, { expect: '#review-card details[open]' },
    { click: '#review-clear', expect: '.ask-menu' }, { click: '.ask-menu button:has-text("Clear")', absent: '.ask-menu' }, { expect: '#review-card details[open]' },
    { send: { state: { ...reviewing, review: { running: false, picked: ['correctness'] } } }, absent: '#review-card:visible' },
  ] },
  // The usage chip opens its numbers like every other popup, without folding the card it sits in.
  'review-usage': { state: reviewUsage, messages: [{ state: reviewUsage }, filesMessage], saved: { view: 'files' }, width: 1100, steps: [
    { scrollTo: '#review-card', grows: '#review-card .usage-chip', expect: '.usage-popover:visible', text: 'Turns' }, { onScreen: '.usage-popover' }, { expect: '#review-card details[open]', shot: 'review-usage.png' },
    { press: 'Escape', absent: '.usage-popover:visible' },
  ] },
  // Re-check findings stays once every finding is resolved, to confirm they are fixed.
  'review-recheck': { state: reviewing, messages: [{ state: reviewing }, filesMessage], saved: { view: 'files' }, width: 1100, steps: [
    { scrollTo: '#review-card', expect: '.review-recheck', text: '1 open finding' },
    { send: { state: { ...reviewing, threads: reviewing.threads.map((each) => each.origin === 'review' ? { ...each, resolved: true } : each) } }, expect: '.review-recheck', text: 'All findings resolved' },
    { click: '.review-recheck button:has-text("Re-check findings")', shot: 'review-recheck.png' },
  ] },
  // Hovering Claude's Diff pair names the model that wrote the message, in a tip that stays on screen.
  'message-model': scene(pullRequest, [
    { hover: '.file[data-path="src/auth/user.ts"] .msg .orb-avatar', wait: 600, shot: 'message-model.png' },
    { css: ['.file[data-path="src/auth/user.ts"] .msg .orb-avatar', '::after', 'content', '"Claude · claude-opus-5-5"'] },
    { css: ['.file[data-path="src/auth/user.ts"] .msg .orb-avatar', '::after', 'left', '0px'] },
  ], { saved: { view: 'code' } }),
  // diffGuide.fontSize sizes the page's text and the boxes holding it, and the code keeps the editor's size.
  'ui-font-size': scene(pullRequest, [
    { css: ['.file[data-path="src/auth/user.ts"] .thread', '', 'font-size', '13px'], expect: '.file[data-path="src/auth/user.ts"] td.code' },
    { send: { fontSize: 16 }, css: ['.file[data-path="src/auth/user.ts"] .thread', '', 'font-size', '17.3333px'] },
    { css: ['.file[data-path="src/auth/user.ts"] .thread', '', 'line-height', '26.6667px'] },
    { css: ['.claude-chip', '', 'min-height', '29.3333px'] }, { css: ['#files-bar .tabs button', '', 'font-size', '17.3333px'] },
    { inside: ['.claude-chip > svg', '.claude-chip'] }, { inside: ['.tabs .count', '.tabs .count'] }, { inside: ['label.viewed', 'label.viewed'] },
    { css: ['.file[data-path="src/auth/user.ts"] tr.hunk td', '', 'font-size', '11px'], shot: 'ui-font-size.png' },
  ], { saved: { view: 'code' } }),
  'ui-font-size-guide': scene(pullRequest, [{ send: { fontSize: 16 }, wait: 300, shot: 'ui-font-size-guide.png' }], { saved: { view: 'code', order: 'guide' } }),
  // Draft reply shows Claude at work under the form, with Stop, until the draft or an error arrives.
  drafting: scene(submitted, [
    { click: '.file[data-path="src/auth/user.ts"] button:has-text("Draft reply")', expect: '.claude-live.drafting .step-call', text: 'Drafting' },
    { expect: '.claude-live.drafting .stop-claude:enabled', shot: 'drafting.png' },
    { click: '.claude-live.drafting .stop-claude', expect: '.claude-live.drafting .stop-claude:disabled' },
    { send: { error: 'Drafting stopped.', form: 'draft:g1' }, absent: '.claude-live.drafting' },
  ], { saved: { view: 'code', replies: { g1: 'say it is fixed' } } }),
  submitted: { state: submitted, messages: [{ state: submitted }, filesMessage], steps: [{ scrollTo: '#conversation', shot: 'submitted.png' }], saved: { view: 'overview' } },
  // The details' count lags at 5; the page counts the 2 pending comments its list shows.
  pending: { state: pendingLag, messages: [{ state: pendingLag }, filesMessage], saved: { view: 'overview' }, steps: [
    { expect: '#finish-count:visible', text: '2', absent: '#review-box:visible' },
    { click: '#finish-review', expect: '#pending-note', text: '2 pending, only you see them' },
    { expect: '#pending-list li', count: 2, absent: '.rail #review-box', shot: 'pending.png', full: true },
  ] },
  // Finish review toggles its form in place on Code; the form's own submit names the verdict.
  finishReview: { state: reviewing, messages: [{ state: reviewing }, filesMessage], saved: { view: 'code' }, steps: [
    { expect: '#finish-label', text: 'Finish review', absent: '#review-box:visible' },
    { click: '#finish-review', stay: '.file[data-path="src/auth/user.ts"]', expect: '#review-box:visible', absent: '#panel-overview:visible' },
    { expect: '[data-verdict="comment"][aria-pressed="true"]' }, { expect: '#submit-review', text: 'Submit comment' }, { expect: '#finish-label', text: 'Finish review' }, { expect: '#finish-count', text: '2' },
    { click: '[data-verdict="approve"]', expect: '#submit-review', text: 'Submit approval', shot: 'finish-review.png' },
    { click: '[data-verdict="requestChanges"]', expect: '#submit-review', text: 'Request changes' },
    { click: '#review-foot button:has-text("Discard pending")', expect: '#review-foot', text: 'Discard 2 pending comments? Nobody saw them yet.', level: ['#review-foot .muted', '#review-foot button.primary'], inside: ['#review-foot .muted', '#review-foot .muted'] }, { inside: ['#review-foot button.primary', '#review-box'], shot: 'finish-discard.png' },
    { click: '#review-foot button:has-text("Cancel")', expect: '#review-foot button', text: 'Discard pending' },
    { click: '#submit-review', expect: '#submit-review[disabled]' },
    { send: { done: 'review' }, absent: '#review-box:visible' }, { expect: '#finish-label', text: 'Finish review' },
    { click: '#finish-review', expect: '[data-verdict="comment"][aria-pressed="true"]' },
    { click: '#finish-review', absent: '#review-box:visible' }, { click: '#finish-review', expect: '#review-box:visible' },
    { click: '#tab-files', absent: '#review-box:visible' },
  ] },
  stale: { state: reviewing, messages: [{ state: reviewing }, filesMessage, { stale: true }], saved: { view: 'files' }, steps: [
    { expect: '#notice', text: 'The base branch moved on GitHub' },
    { send: { notice: { text: 'Refreshed.' } }, expect: '#notice', text: 'Refreshed.' },
    { send: filesMessage, wait: 4500, absent: '#notice span', shot: 'stale.png' },
  ] },
  githubMarkup: { state: githubMarkup, messages: [{ state: githubMarkup }, filesMessage], saved: { view: 'overview' }, steps: [
    { expect: '#conversation pre code .hljs-keyword', text: 'def', absent: '#conversation .pl-k' },
    // GitHub's suggestion table shows as removed and added lines, its line number cells hidden.
    { expect: '#conversation .js-suggested-changes-blob .blob-code-addition', text: 'objects the caller passes', absent: '#conversation .js-suggested-changes-blob .blob-num:visible', scrollTo: '#conversation', shot: 'github-markup.png' },
  ] },
  since: { state: reviewing, messages: [{ state: reviewing }, { ...filesMessage, selection: { range: { kind: 'since' }, whitespace: false } }], steps: [{ shot: 'since.png' }], saved: { view: 'files' } },
  // A previewed file that changes on disk reads its preview again.
  previewRefresh: { state: pullRequest, messages: [{ state: pullRequest }, filesMessage], saved: { view: 'files', previewing: ['README.md'] }, steps: [
    { send: { preview: { path: 'README.md', kind: 'markdown', blocks: [{ startLine: 1, endLine: 1, html: '<p>Old text</p>' }] } }, expect: '#files', text: 'Old text' },
    { send: { ...filesMessage, files: files.map((each) => each.path === 'README.md' ? { ...each, additions: 7 } : each) }, expect: '#files', text: 'Loading preview' },
    { send: { preview: { path: 'README.md', kind: 'markdown', blocks: [{ startLine: 1, endLine: 1, html: '<p>New text</p>' }] } }, expect: '#files', text: 'New text', shot: 'preview-refresh.png' },
  ] },
};
