import { readFile, stat, writeFile } from 'node:fs/promises';
import { basename, join, relative, sep } from 'node:path';
import * as vscode from 'vscode';
import { readConversationContext } from '../../agents/claude/claudeSessions.js';
import { CodeReview, readPicks, reviewView, savePicks } from '../../agents/claude/reviewRunner.js';
import type { AgentCodeReview } from '../../core/agent.js';
import { anchorFromText, fileAnchor, withColumns } from '../../core/anchors.js';
import { prepareHighlighting } from '../../core/codePreview.js';
import type { CodeAnchor, ReviewBridge, ReviewStore, ReviewThread } from '../../core/contracts.js';
import { resolveExecutable } from '../../core/executables.js';
import { type ChangeRequestSummary, githubFeatures } from '../../core/forge.js';
import { getHeadRevision, isWorkspaceRelativePath, readGitBase } from '../../core/git/git.js';
import { git } from '../../core/git/worktrees.js';
import { clearReview, recheckRequest } from '../../core/review.js';
import { markRangeRead, readReadRanges, readReviewedFiles, setFileReviewed, unmarkRangesRead } from '../../core/reviewedFiles.js';
import { applySuggestion, parseSuggestions } from '../../core/suggestions.js';
import { type ColorFiles, colorInBatches, type FileDiff, highlightSource, knownColors, readPullRequestDiffPlainFirst, type Uncolored, wholeFileCode, wholeFileDiff } from '../../core/unifiedDiff.js';
import { mediaType } from '../../page/media.js';
import { eventIntents, threadView } from '../../page/overviewState.js';
import { readFilePreview, readMediaSides } from '../../page/preview/fileContent.js';
import { implementThreadRequest } from '../../page/pullRequest/threadActions.js';
import type { DiffSelection, FilesView, OverviewActions, OverviewReveal, OverviewState, PageComment } from '../../page/protocol.js';
import { DefinitionPeeks } from './definitions.js';
import { readFileIcons } from './fileIcons.js';
import { loginShell } from './pullRequestSessions.js';
import { revealOpenPage, showPullRequestOverview } from './reviewPanel.js';
import type { ClaudeLauncher } from './setup.js';

/** Page key of the window folder's local review; other checkouts add their folder. */
export const mainPageKey = 'local';
const extrasKey = 'diffGuide.localReview.files';
/** How long a branch's PR lookup holds before the page asks GitHub again. */
const pullRequestLookupMs = 60_000;
/** Larger files show as binary instead of being highlighted whole. */
const maxWholeFileBytes = 1024 * 1024;
/** A folder outside Git shows at most this many of its files at first; Show on review page adds others. */
const maxFolderFiles = 200;
/** How many of a folder's files the page knows by name, for file icons and links. */
const maxFolderListing = 10_000;

/** Repository-relative paths Git reports with `-z`, keeping only safe ones. */
export async function gitPaths(root: string, args: readonly string[]): Promise<readonly string[]> {
  return (await git(root, ['-c', 'core.quotePath=false', ...args, '-z'])).split('\0').filter(isWorkspaceRelativePath);
}

/** Every file Git tracks or would track in `root`, without ignored files. */
export function listRepositoryFiles(root: string): Promise<readonly string[]> {
  return gitPaths(root, ['ls-files', '--cached', '--others', '--exclude-standard']);
}

/** What a file shown whole holds: undefined when it is not a readable file, `large` past `maxWholeFileBytes`. */
async function wholeFileContent(root: string, path: string): Promise<Buffer | 'large' | undefined> {
  const file = join(root, path);
  const info = await stat(file).catch(() => undefined);
  if (info?.isFile() !== true) return undefined;
  return info.size > maxWholeFileBytes ? 'large' : await readFile(file);
}

const largeFile = (path: string, change: 'added' | 'unchanged'): FileDiff => ({ path, change, binary: true, additions: 0, deletions: 0, hunks: [] });

/** A file shown whole, or undefined when it is not a readable file. */
export async function wholeFile(root: string, path: string, change: 'added' | 'unchanged'): Promise<FileDiff | undefined> {
  const content = await wholeFileContent(root, path);
  return content === undefined ? undefined : content === 'large' ? largeFile(path, change) : wholeFileDiff(path, content, change);
}

/** A file shown whole from colors already known, with `color` to build it colored when some were missing. */
async function wholeFilePlainFirst(root: string, path: string, change: 'added' | 'unchanged'): Promise<{ diff: FileDiff; color?: Uncolored } | undefined> {
  const content = await wholeFileContent(root, path);
  if (content === undefined) return undefined;
  if (content === 'large') return { diff: largeFile(path, change) };
  const { colorize, missed } = knownColors();
  const diff = wholeFileDiff(path, content, change, colorize);
  return missed() ? { diff, color: { sources: wholeFileCode(path, content), build: () => wholeFileDiff(path, content, change) } } : { diff };
}

/** What Claude's connection shows on the page: whether comments reach a session, and how many wait. */
export function localClaudeStatus(bridge: Pick<ReviewBridge, 'state'>, waiting: number): OverviewState['claude'] {
  const { connected, deliveryReady } = bridge.state;
  const text = !connected ? 'Claude not connected' : deliveryReady === true ? 'Claude connected' : 'Delivery paused';
  return { text: waiting > 0 ? `${text} · ${waiting} waiting` : text, running: false, retry: false };
}

/** Claude's status on a page whose comments go to a conversation you connect, with that conversation's context size once its receiver has reached the bridge. */
export async function connectedClaudeStatus(bridge: ReviewBridge, waiting: number, terminal: boolean): Promise<OverviewState['claude']> {
  const { sessionId, deliveryReady } = bridge.state;
  const context = sessionId === undefined ? undefined : await readConversationContext(bridge.descriptor.workspaceRoot, sessionId).catch(() => undefined);
  return { ...localClaudeStatus(bridge, waiting), ...context === undefined ? {} : { context }, link: { delivering: deliveryReady === true, terminal } };
}

/**
 * The workspace repository's uncommitted changes on the review page.
 * Comments go to the workspace store, which delivers them to the Claude session connected through hooks.
 * Files outside the diff can be opened on the page whole, and stay while they have open threads.
 */
export class LocalReview implements vscode.Disposable {
  readonly #filesChanged = new vscode.EventEmitter<void>();
  /** Fires shortly after files in the repository change on disk. */
  readonly onDidChangeFiles = this.#filesChanged.event;
  readonly #marksChanged = new vscode.EventEmitter<void>();
  readonly #disposables: vscode.Disposable[] = [this.#filesChanged, this.#marksChanged];
  readonly #definitions: DefinitionPeeks;
  /** Paths the last file read showed, which comments and marks must stay inside. */
  #shown: readonly FileDiff[] = [];
  #selection: DiffSelection = { range: { kind: 'all' }, whitespace: false };
  /** Finds the branch's PR and opens it in this page's place; unset when GitHub is not available. */
  #pullRequests: BranchPullRequests | undefined;
  /** The last PR lookup, by branch; `pullRequest` is undefined when the branch has no open PR of yours. */
  #found: { readonly branch: string; readonly at: number; readonly pullRequest: ChangeRequestSummary | undefined } | undefined;
  #looking: string | undefined;
  /** Suggestion options written to files while the page is open, by thread, and the content before, so Discard can put it back. */
  readonly #applied = new Map<string, { readonly message: number; readonly option: number; readonly path: string; readonly before: string; readonly after: string }>();
  readonly #codeReview: AgentCodeReview;
  /** Whether the folder is outside Git, so its page shows its files whole instead of a diff. */
  readonly #plain: Promise<boolean>;

  constructor(
    private readonly context: vscode.ExtensionContext,
    /** The repository's top folder, which is also the workspace folder. */
    readonly root: string,
    private readonly store: ReviewStore,
    private readonly bridge: ReviewBridge,
    /** Where review marks are kept, outside the repository. */
    private readonly dataPath: string,
    /** Starts and connects the Claude conversation that gets this page's comments. */
    private readonly launcher: ClaudeLauncher,
    /** Names this checkout's page; also keeps its opened files apart from other checkouts'. */
    private readonly pageKey: string = mainPageKey,
  ) {
    this.#definitions = new DefinitionPeeks(root);
    this.#plain = git(root, ['rev-parse', '--is-inside-work-tree']).then(() => false, () => true);
    const output = vscode.window.createOutputChannel(`Claude · Review ${basename(root)}`);
    const configuration = vscode.workspace.getConfiguration('diffGuide');
    this.#codeReview = new CodeReview({
      store, cwd: root, dataPath, role: 'author',
      log: (line) => { output.appendLine(`[${new Date().toLocaleTimeString()}] ${line}`); },
      resolve: async () => {
        const claudePath = configuration.get<string>('claudePath', 'claude');
        const shell = loginShell();
        return shell === undefined ? { executable: await resolveExecutable(claudePath, root) } : { executable: claudePath, shell };
      },
      guard: async () => ({ guard: join(context.extensionPath, 'dist', 'edit-guard.cjs'), node: await resolveExecutable(configuration.get<string>('nodePath', 'node'), root) }),
    });
    this.#disposables.push(output, this.#codeReview);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(root, '**/*'));
    const changed = (uri: vscode.Uri): void => {
      const inGit = uri.fsPath.split(/[\\/]/u).includes('.git');
      if (inGit && !/[\\/]\.git[\\/](?:HEAD|index)$/u.test(uri.fsPath)) return;
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(() => { timer = undefined; this.#filesChanged.fire(); }, 500);
    };
    this.#disposables.push(watcher, watcher.onDidChange(changed), watcher.onDidCreate(changed), watcher.onDidDelete(changed),
      { dispose: () => { if (timer !== undefined) clearTimeout(timer); } });
  }

  /** Let the page find this branch's PR and open it in its place. */
  usePullRequests(pullRequests: BranchPullRequests): void {
    this.#pullRequests = pullRequests;
  }

  /** Whether a code review runs on this checkout. */
  get reviewing(): boolean {
    return this.#codeReview.activity.running;
  }

  readonly onDidChangeReview: vscode.Event<void> = (listener, thisArgs, disposables) => this.#codeReview.onDidChange(listener, thisArgs, disposables);

  /** The page key, for a page that takes over this one's tab. */
  get key(): string {
    return this.pageKey;
  }

  /** The branch's PR from the last lookup; a stale or missing one is looked up again and redraws the page when it arrives. */
  #branchPullRequest(branch: string): ChangeRequestSummary | undefined {
    const known = this.#found?.branch === branch ? this.#found : undefined;
    const pullRequests = this.#pullRequests;
    if (pullRequests !== undefined && (known === undefined || Date.now() - known.at > pullRequestLookupMs) && this.#looking !== branch) {
      this.#looking = branch;
      const done = (pullRequest: ChangeRequestSummary | undefined): void => {
        if (this.#looking === branch) this.#looking = undefined;
        const changed = this.#found?.branch !== branch || this.#found.pullRequest?.number !== pullRequest?.number;
        this.#found = { branch, at: Date.now(), pullRequest };
        // A later turn, so a page still opening has subscribed to redraws by then.
        if (changed) setTimeout(() => { this.#marksChanged.fire(); }, 0);
      };
      void pullRequests.find(branch).then(done, () => { done(undefined); });
    }
    return known?.pullRequest;
  }

  /** Whether a path is part of the page's last file read. */
  #shows(path: string): boolean {
    return this.#shown.some((file) => file.path === path);
  }

  #extras(): readonly string[] {
    return this.context.workspaceState.get<readonly string[]>(this.#extrasKey, []).filter(isWorkspaceRelativePath);
  }

  get #extrasKey(): string {
    return this.pageKey === mainPageKey ? extrasKey : `${extrasKey}:${this.root}`;
  }

  async #keep(path: string): Promise<void> {
    const extras = this.#extras();
    if (!extras.includes(path)) await this.context.workspaceState.update(this.#extrasKey, [...extras, path]);
  }

  /** Open the page, scrolled to `reveal` when given. */
  async open(reveal?: OverviewReveal): Promise<void> {
    if (revealOpenPage(this.pageKey, reveal)) return;
    await showPullRequestOverview(this.pageKey, () => this.#read(), (listener) => vscode.Disposable.from(
      toDisposable(this.store.onChange(() => { listener(undefined); })),
      toDisposable(this.bridge.onChange(() => { listener(undefined); })),
      this.launcher.onDidChange(listener),
      this.#marksChanged.event(listener),
      this.#codeReview.onDidChange(listener),
    ), this.#actions(), this.context.extensionUri, reveal, this.onDidChangeFiles);
  }

  /** Show a file on the page, whole when it has no changes. */
  async openFile(path: string): Promise<void> {
    if (!isWorkspaceRelativePath(path)) throw new Error(`Unsupported file path: ${path}`);
    await this.#keep(path);
    await this.open({ path, reload: true });
  }

  async #base(): Promise<string> {
    return await getHeadRevision(this.root) ?? 'unborn';
  }

  /** The folder's files by name, for a folder outside Git, without `node_modules`. */
  async #folderFiles(): Promise<readonly string[]> {
    const found = await vscode.workspace.findFiles(new vscode.RelativePattern(this.root, '**/*'), '**/node_modules/**', maxFolderListing);
    return found.map((uri) => relative(this.root, uri.fsPath).split(sep).join('/')).filter(isWorkspaceRelativePath).sort((a, b) => a.localeCompare(b));
  }

  /**
   * Changed files against HEAD, untracked files as added, then kept files and files with open threads shown whole.
   * A folder outside Git has no changes, so its first files show whole instead.
   */
  async readFiles(select?: DiffSelection): Promise<FilesView> {
    const whitespace = select?.whitespace ?? this.#selection.whitespace;
    const plain = await this.#plain;
    const head = plain ? undefined : await getHeadRevision(this.root);
    const [{ files: tracked, colored: trackedColored }, untracked, repositoryFiles] = await Promise.all([
      head === undefined ? { files: [] as FileDiff[], colored: undefined } : readPullRequestDiffPlainFirst(this.root, head, { ignoreWhitespace: whitespace }),
      plain ? [] : head === undefined ? listRepositoryFiles(this.root) : gitPaths(this.root, ['ls-files', '--others', '--exclude-standard']),
      plain ? this.#folderFiles() : listRepositoryFiles(this.root).catch(() => []),
    ]);
    const changed = new Set([...tracked.map((file) => file.path), ...untracked]);
    const threadPaths = this.store.threads.filter((thread) => !thread.resolved && thread.anchor.scope !== 'pullRequest').map((thread) => thread.anchor.path);
    const folderFiles = plain ? repositoryFiles.slice(0, maxFolderFiles) : [];
    const extras = [...new Set([...folderFiles, ...this.#extras(), ...threadPaths])].filter((path) => !changed.has(path));
    const preparing = prepareHighlighting([...untracked, ...extras]);
    const whole = (await Promise.all([
      ...untracked.map((path) => wholeFilePlainFirst(this.root, path, 'added')),
      ...extras.map((path) => wholeFilePlainFirst(this.root, path, 'unchanged')),
    ])).filter((file) => file !== undefined);
    const byPath = (a: FileDiff, b: FileDiff): number => a.path.localeCompare(b.path);
    const files = [...tracked, ...whole.map(({ diff }) => diff)].sort(byPath);
    this.#shown = files;
    this.#selection = { range: { kind: 'all' }, whitespace };
    // Viewed marks and progress count the files shown, so the page's state is read again for them.
    this.#marksChanged.fire();
    const icons = await readFileIcons([...new Set([...repositoryFiles, ...files.map((file) => file.path)])]).catch(() => undefined);
    const colored: ColorFiles | undefined = trackedColored === undefined && whole.every(({ color }) => color === undefined) ? undefined : async (onBatch) => {
      const trackedDone = trackedColored === undefined ? tracked : await trackedColored(onBatch);
      await preparing;
      const wholeDone = await colorInBatches(whole.map(({ diff, color }) => color ?? diff), onBatch);
      return [...trackedDone, ...wholeDone].sort(byPath);
    };
    return { files, repositoryFiles, selection: this.#selection, atHead: true, ...icons === undefined ? {} : { icons }, ...colored === undefined ? {} : { colored } };
  }

  async #read(): Promise<OverviewState> {
    const plain = await this.#plain;
    const base = await this.#base();
    const paths = this.#shown.map((file) => file.path);
    const [viewed, read, current] = await Promise.all([
      readReviewedFiles(this.root, paths, this.dataPath),
      readReadRanges(this.root, base, this.dataPath).catch(() => []),
      git(this.root, ['branch', '--show-current']).then((name) => name.trim(), () => ''),
    ]);
    const branch = current || base.slice(0, 7);
    const pullRequest = current === '' ? undefined : this.#branchPullRequest(current);
    const intents = eventIntents(this.store.events);
    return {
      localMode: true,
      features: githubFeatures,
      ...pullRequest === undefined ? {} : { branchPullRequest: { number: pullRequest.number, title: pullRequest.title } },
      title: plain ? `Local · ${basename(this.root)}` : `Local · ${basename(this.root)} @ ${branch}`,
      heading: basename(this.root),
      author: '',
      headBranch: plain ? '' : branch,
      baseBranch: 'HEAD',
      url: '',
      viewed: [...viewed],
      read,
      reviewed: { done: viewed.size, total: paths.length },
      claude: await connectedClaudeStatus(this.bridge, this.store.pendingEvents.length, this.launcher.hasTerminal),
      analysis: { running: false, stale: false },
      // Claude's code review reads a diff, which a folder outside Git does not have.
      ...plain ? {} : { review: await reviewView(this.#codeReview, readPicks(this.context.globalState, this.root)) },
      threads: this.store.threads.map((thread) => {
        const view = threadView(thread, { intents });
        const applied = this.#applied.get(thread.id);
        return applied === undefined ? view : { ...view, applied: { message: applied.message, option: applied.option, done: 'applied' as const } };
      }),
    };
  }

  #findThread(id: string): ReviewThread {
    const thread = this.store.threads.find((candidate) => candidate.id === id);
    if (thread === undefined) throw new Error('This thread no longer exists.');
    return thread;
  }

  async #anchor({ path, side, startLine, endLine }: Omit<PageComment, 'text' | 'intent'>): Promise<CodeAnchor> {
    if (!this.#shows(path)) throw new Error(`${path} is not on this page.`);
    const base = await this.#base();
    const content = side === 'old' ? await readGitBase(this.root, path, base) : await readFile(join(this.root, path), 'utf8');
    return anchorFromText(content, { path, startLine, endLine, side: side === 'old' ? 'original' : 'working', baseRevision: base });
  }

  #fileUri(path: string): vscode.Uri {
    return vscode.Uri.file(join(this.root, path));
  }

  #actions(): OverviewActions {
    const unsupported = (): Promise<never> => Promise.reject(new Error('This needs a pull request.'));
    const onPage = (path: string): void => { if (!this.#shows(path)) throw new Error(`${path} is not on this page.`); };
    return {
      readFiles: (select) => this.readFiles(select),
      readContext: async (path) => {
        onPage(path);
        await prepareHighlighting([path]);
        return highlightSource(await readFile(join(this.root, path), 'utf8'), path);
      },
      readPreview: async (path) => { onPage(path); return readFilePreview(this.root, path); },
      readMedia: async (path) => {
        const file = this.#shown.find((each) => each.path === path);
        if (file === undefined || mediaType(path) === undefined) throw new Error(`${path} is not an image or PDF on this page.`);
        return readMediaSides(this.root, file, await this.#base());
      },
      findDefinition: async (at, line, column) => {
        if ('peek' in at) return this.#definitions.find(this.#definitions.location(at.peek).uri, line, column);
        onPage(at.path);
        return this.#definitions.find(this.#fileUri(at.path), line, column);
      },
      hasDefinition: async (at, line, column) => {
        if ('peek' in at) return this.#definitions.has(this.#definitions.location(at.peek).uri, line, column);
        return this.#shows(at.path) && this.#definitions.has(this.#fileUri(at.path), line, column);
      },
      missingLanguage: async (at) => {
        if ('peek' in at) return this.#definitions.missingLanguage(this.#definitions.location(at.peek).uri);
        return this.#shows(at.path) ? this.#definitions.missingLanguage(this.#fileUri(at.path)) : undefined;
      },
      openDefinition: async (peek) => {
        const { uri, range } = this.#definitions.location(peek);
        await vscode.window.showTextDocument(uri, { selection: range, preview: true });
      },
      comment: async ({ text, intent, columns, ...lines }) => {
        await this.store.submit(withColumns(await this.#anchor(lines), columns), text, intent);
      },
      commentOnFile: async (path, text, intent) => {
        onPage(path);
        await this.store.submit(fileAnchor(await readFile(join(this.root, path), 'utf8'), { path, side: 'working', baseRevision: await this.#base() }), text, intent);
      },
      reply: async (id, text, intent) => {
        const thread = this.#findThread(id);
        if (thread.resolved) throw new Error('Reopen this thread before replying.');
        if (thread.archived) throw new Error('Unarchive this thread before replying.');
        await this.store.submit(thread.anchor, text || implementThreadRequest, intent, id);
      },
      recheck: async (id) => {
        const thread = this.#findThread(id);
        if (thread.origin !== 'review' || thread.archived) throw new Error('Only open or resolved code review findings can be re-checked.');
        await this.store.submit(thread.anchor, recheckRequest, 'ask', thread.id, true);
      },
      resolve: (id, resolved) => this.store.resolve(this.#findThread(id).id, resolved),
      archive: (id, archived) => this.store.archive(this.#findThread(id).id, archived),
      withdraw: async (id) => {
        const taken = await this.store.withdraw(this.#findThread(id).id);
        return { ...taken, text: taken.text === implementThreadRequest ? '' : taken.text };
      },
      setViewed: async (path, viewed) => {
        onPage(path);
        await setFileReviewed(this.root, path, viewed, this.dataPath);
        this.#marksChanged.fire();
      },
      markRead: async (range, fileDone) => {
        onPage(range.path);
        await markRangeRead(this.root, await this.#base(), range, this.dataPath);
        if (fileDone) await setFileReviewed(this.root, range.path, true, this.dataPath);
        this.#marksChanged.fire();
      },
      unmarkRead: async (ids) => {
        await unmarkRangesRead(this.root, ids, this.dataPath);
        this.#marksChanged.fire();
      },
      openInEditor: async (path) => { await vscode.window.showTextDocument(this.#fileUri(path), { preview: false }); },
      openFile: (path) => this.openFile(path),
      closeFiles: async (paths) => {
        await this.context.workspaceState.update(this.#extrasKey, this.#extras().filter((each) => !paths.includes(each)));
      },
      openTerminal: () => this.launcher.connect({ how: 'show' }).then(() => undefined),
      // The conversation you connected answers here, so there is no background run to stop.
      stopClaude: async () => undefined,
      seeAnswers: async () => undefined,
      openPullRequest: async () => {
        const pullRequest = this.#found?.pullRequest;
        if (pullRequest === undefined || this.#pullRequests === undefined) throw new Error('This branch has no open pull request.');
        await this.#pullRequests.open(pullRequest);
      },
      claudeConversations: () => this.launcher.conversations(),
      connectClaude: (choice) => this.launcher.connect(choice),
      revealThread: async (id) => { await this.openFile(this.#findThread(id).anchor.path); },
      applySuggestion: async (id, message, option) => {
        const { anchor, messages } = this.#findThread(id);
        const suggestion = parseSuggestions(messages[message]?.text ?? '')[option];
        if (suggestion === undefined) throw new Error('This suggestion no longer exists.');
        if (anchor.side !== 'working') throw new Error('Suggestions apply only to the current version of a file.');
        const file = join(this.root, anchor.path);
        const before = await readFile(file, 'utf8');
        const after = applySuggestion(before, anchor, suggestion);
        await writeFile(file, after);
        this.#applied.set(id, { message, option, path: anchor.path, before, after });
        this.#marksChanged.fire();
      },
      discardSuggestion: async (id) => {
        const change = this.#applied.get(id);
        if (change === undefined) throw new Error('There is no applied suggestion to discard.');
        const file = join(this.root, change.path);
        if (await readFile(file, 'utf8') !== change.after) throw new Error(`${change.path} changed since the suggestion was applied, so it was not discarded.`);
        await writeFile(file, change.before);
        this.#applied.delete(id);
        this.#marksChanged.fire();
      },
      pollGitHub: async () => ({ reload: false, files: false }),
      refresh: () => Promise.resolve(undefined),
      retry: () => undefined,
      dismissConflictQuestion: () => undefined,
      undoSync: () => Promise.reject(new Error('There is no sync to undo.')),
      dismissSyncUndo: () => undefined,
      answerSync: () => undefined,
      dismissSyncQuestion: () => undefined,
      stopAnalysis: () => undefined,
      review: async (picks, focus) => {
        await savePicks(this.context.globalState, this.root, picks);
        const { files } = await this.readFiles();
        this.#codeReview.start({
          files, reviewers: picks, about: `Uncommitted changes in ${basename(this.root)}`, ...focus === undefined ? {} : { focus },
          anchor: (range) => this.#anchor(range),
        });
      },
      stopReview: () => { this.#codeReview.stop(); },
      clearReview: () => clearReview(this.store, this.#codeReview),
      dropReviewRun: () => { this.#codeReview.dropRun(); },
      pickReviewers: async (picks) => { await savePicks(this.context.globalState, this.root, picks); this.#marksChanged.fire(); },
      publish: unsupported, postToGitHub: unsupported, commentOnGitHub: unsupported, commentOnGitHubFile: unsupported, replyOnGitHub: unsupported, askAboutGitHub: unsupported, askAboutComment: unsupported, commentOnPullRequest: unsupported, resolveOnGitHub: unsupported,
      deleteOnGitHub: unsupported, push: unsupported, readCommit: unsupported, submitReview: unsupported, merge: unsupported, addComment: unsupported,
      editComment: unsupported, deleteIssueComment: unsupported, hideComment: unsupported, react: unsupported, discardReview: unsupported,
      dismissReview: unsupported, rerequestReview: unsupported, updateBranch: unsupported, enableAutoMerge: unsupported, disableAutoMerge: unsupported,
      enqueue: unsupported, dequeue: unsupported, revert: unsupported, restoreBranch: unsupported, rerun: unsupported, approveRuns: unsupported,
      openLinked: unsupported, pushLinked: unsupported, draftLinked: unsupported, link: unsupported, unlink: unsupported,
      branches: unsupported, changeBase: unsupported, renderMarkdown: unsupported, commitSuggestions: unsupported, publishSuggestion: unsupported,
      fixConflicts: unsupported, editTitle: unsupported, editBody: unsupported, pickerOptions: unsupported, pick: unsupported, setDraft: unsupported,
      setOpen: unsupported, deleteBranch: unsupported, removeWorktree: unsupported, analyze: unsupported,
    };
  }

  dispose(): void {
    for (const disposable of this.#disposables) disposable.dispose();
  }
}

/** Your open PRs by head branch, and opening one on the checkout in the local page's place. */
export interface BranchPullRequests {
  find(branch: string): Promise<ChangeRequestSummary | undefined>;
  open(pullRequest: ChangeRequestSummary): Promise<void>;
}

/** A store or bridge subscription as a VS Code disposable. */
export function toDisposable(disposable: { dispose(): void }): vscode.Disposable {
  return { dispose: () => { disposable.dispose(); } };
}
