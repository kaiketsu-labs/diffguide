import type {
  ChangeRequestComment, ChangeRequestConversation, ChangeRequestDetails, ChangeRequestEdit, ChangeRequestFile, ChangeRequestSummary, ChangeRequestVersion, CommentKind,
  Forge, ForgeFeatures, ForgeRepository, LinkedChangeRequestState, ListVersion, MergeMessage, MergeMethod, PickerOptions, ReactionContent, RemoteThread, ReviewerSet, ReviewEvent,
} from '../../core/forge.js';
import { git } from '../../core/git/worktrees.js';
import { gitlabGraphql, gitlabList, gitlabPoll, gitlabRequest, isGitLabHost } from './gitlabApi.js';
import {
  absoluteHtml, conversationFields, crossReferenceNodes, detailsFields, discussionsField, draftPrefix, emojiName, linkedFields, lineRanges, list, nodes, noteFields, object,
  parseConversation, parseDetails, parseDraftThreads, parseFiles, parseLinkedState, parseSummaries, parseSummary, parseThreads, summaryFields, text,
} from './parse.js';
import { commentPosition } from './position.js';
import { type GitLabRemote, gitLabRemoteName, pickGitLabRemote } from './remotes.js';

export const gitlabFeatures: ForgeFeatures = { name: 'GitLab', updateBranchMethods: ['rebase'] };

/** Open MRs by the viewer and requesting the viewer's review, keyed by lowercase project path. */
type Listing = ReadonlyMap<string, { readonly mine: readonly ChangeRequestSummary[]; readonly reviewRequested: readonly ChangeRequestSummary[] }>;

const listPages = 10;

/** Group MRs from the viewer's lists by project path. */
export function groupByProject(mine: readonly unknown[], reviewRequested: readonly unknown[], viewer: string): Listing {
  const grouped = new Map<string, { mine: ChangeRequestSummary[]; reviewRequested: ChangeRequestSummary[] }>();
  const add = (node: unknown, into: 'mine' | 'reviewRequested'): void => {
    const record = object(node);
    const path = text(object(record['project'])['fullPath']).toLowerCase();
    const summary = parseSummary(record, viewer);
    if (path === '' || summary === undefined) return;
    const entry = grouped.get(path) ?? { mine: [], reviewRequested: [] };
    entry[into].push(summary);
    grouped.set(path, entry);
  };
  for (const node of mine) add(node, 'mine');
  for (const node of reviewRequested) add(node, 'reviewRequested');
  return grouped;
}

/** Turn the GitHub-style qualifiers the sidebar sends, such as `is:open author:@me head:branch`, into GitLab's MR filters; other words become a text search. */
export function searchFilters(query: string, viewer: string): Record<string, unknown> {
  const filters: Record<string, unknown> = { sort: 'CREATED_DESC' };
  const words: string[] = [];
  const user = (value: string): string => value === '@me' ? viewer : value;
  for (const token of query.trim().split(/\s+/u).filter(Boolean)) {
    const [key = '', ...rest] = token.split(':');
    const value = rest.join(':');
    if (value === '') { words.push(token); continue; }
    if (key === 'is' && value === 'pr') continue;
    if (key === 'is' && ['open', 'closed', 'merged'].includes(value)) filters['state'] = value === 'open' ? 'opened' : value;
    else if (key === 'is' && value === 'draft') filters['draft'] = true;
    else if (key === 'author') filters['authorUsername'] = user(value);
    else if (key === 'assignee') filters['assigneeUsername'] = user(value);
    else if (key === 'review-requested' || key === 'reviewed-by') filters['reviewerUsername'] = user(value);
    else if (key === 'head') filters['sourceBranches'] = [value];
    else if (key === 'base') filters['targetBranches'] = [value];
    else if (key === 'label') filters['labelName'] = [...list(filters['labelName']).map(text), value.replaceAll('"', '')];
    else if (key === 'sort') filters['sort'] = value.startsWith('updated') ? (value.endsWith('asc') ? 'UPDATED_ASC' : 'UPDATED_DESC') : value.endsWith('asc') ? 'CREATED_ASC' : 'CREATED_DESC';
    else words.push(token);
  }
  if (words.length > 0) filters['search'] = words.join(' ');
  return filters;
}

/** Query merge requests on a GitLab host with the user's token. */
export class GitLabProvider implements Forge {
  readonly features = gitlabFeatures;
  /** One listing per GitLab host serves every project's MR lists. */
  static readonly #listings = new Map<string, Promise<Listing>>();
  static readonly #providers = new Map<string, GitLabProvider>();
  #project: Promise<GitLabRemote> | undefined;
  #remotes: Promise<string> | undefined;
  #viewer: Promise<Record<string, unknown>> | undefined;
  #settings: Promise<Record<string, unknown>> | undefined;
  readonly #ids = new Map<number, Promise<string>>();
  /** The MR each thread read so far belongs to, since GitLab's reply mutation needs it and a thread id alone cannot say. */
  readonly #threadOwners = new Map<string, string>();

  private constructor(private readonly workspaceRoot: string) {}

  static async connect(workspaceRoot: string): Promise<GitLabProvider> {
    let provider = GitLabProvider.#providers.get(workspaceRoot);
    if (provider === undefined) GitLabProvider.#providers.set(workspaceRoot, provider = new GitLabProvider(workspaceRoot));
    return provider;
  }

  /** List again and re-read remotes on the next listing. */
  static forget(): void {
    GitLabProvider.#listings.clear();
    GitLabProvider.#providers.clear();
  }

  /** Whether the workspace's remotes point at a GitLab host. */
  static async serves(workspaceRoot: string): Promise<boolean> {
    const config = await git(workspaceRoot, ['config', '--get-regexp', '^remote\\.']).catch(() => '');
    return pickGitLabRemote(config, isGitLabHost) !== undefined;
  }

  async readRepository(): Promise<ForgeRepository> {
    const { host, path } = await this.#repo();
    return { name: path, url: `https://${host}/${path}` };
  }

  async listMine(): Promise<readonly ChangeRequestSummary[]> {
    return (await this.#listed()).mine;
  }

  async listReviewRequested(): Promise<readonly ChangeRequestSummary[]> {
    return (await this.#listed()).reviewRequested;
  }

  async #listed(): Promise<{ readonly mine: readonly ChangeRequestSummary[]; readonly reviewRequested: readonly ChangeRequestSummary[] }> {
    const { host, path } = await this.#repo();
    let listing = GitLabProvider.#listings.get(host);
    if (listing === undefined) {
      listing = this.#listAll(host);
      listing.catch(() => { GitLabProvider.#listings.delete(host); });
      GitLabProvider.#listings.set(host, listing);
    }
    return (await listing).get(path.toLowerCase()) ?? { mine: [], reviewRequested: [] };
  }

  async #listAll(host: string): Promise<Listing> {
    let viewer = '';
    const all = async (field: string): Promise<unknown[]> => {
      const found: unknown[] = [];
      let after: string | null = null;
      for (let page = 0; page < listPages; page++) {
        const data = await gitlabGraphql(host, `query($after:String){currentUser{username ${field}(state:opened,first:100,after:$after,sort:CREATED_DESC){
          pageInfo{hasNextPage endCursor} nodes{${summaryFields}}}}}`, { after });
        const user = object(data['currentUser']);
        viewer = text(user['username']);
        const connection = object(user[field]);
        found.push(...list(connection['nodes']));
        const info = object(connection['pageInfo']);
        if (info['hasNextPage'] !== true) break;
        after = text(info['endCursor']);
      }
      return found;
    };
    const [mine, reviewRequested] = await Promise.all([all('authoredMergeRequests'), all('reviewRequestedMergeRequests')]);
    return groupByProject(mine, reviewRequested, viewer);
  }

  async listFiles(number: number): Promise<readonly ChangeRequestFile[]> {
    return parseFiles(await this.#diffs(number));
  }

  /** Fetch GitLab's `refs/merge-requests/<n>/head`, which also covers MRs from forks, through the user's git credentials. */
  async checkout(number: number, worktree: string): Promise<void> {
    const project = await this.#repo();
    const remote = gitLabRemoteName(await this.#remoteConfig(), project) ?? `https://${project.host}/${project.path}.git`;
    await git(worktree, ['fetch', '--quiet', remote, `refs/merge-requests/${number}/head`]);
    await git(worktree, ['checkout', '--quiet', '--detach', 'FETCH_HEAD']);
  }

  /** GitLab keeps Viewed marks in the browser only, so DiffGuide's own marks are all there is. */
  async viewedFiles(): Promise<ReadonlySet<string>> {
    return new Set();
  }

  async setViewed(): Promise<void> {}

  async publishComment(number: number, comment: ChangeRequestComment, pending: boolean): Promise<string> {
    const mergeRequest = object(await this.#rest(`merge_requests/${number}`, 'GET'));
    const refs = object(mergeRequest['diff_refs']);
    const file = (await this.#diffs(number)).map(object).find((entry) => entry['new_path'] === comment.path || entry['old_path'] === comment.path);
    const position = {
      base_sha: refs['base_sha'], start_sha: refs['start_sha'], head_sha: refs['head_sha'],
      ...commentPosition(comment.path, text(file?.['diff']), comment.side, comment.lines),
      ...(file === undefined ? {} : { old_path: file['old_path'], new_path: file['new_path'] }),
    };
    const url = text(mergeRequest['web_url']);
    if (pending) {
      await this.#rest(`merge_requests/${number}/draft_notes`, 'POST', { note: comment.body, position });
      return url;
    }
    const created = object(await this.#rest(`merge_requests/${number}/discussions`, 'POST', { body: comment.body, position }));
    const note = object(list(created['notes'])[0]);
    return `${url}#note_${String(note['id'])}`;
  }

  async details(number: number): Promise<ChangeRequestDetails> {
    const { host, path } = await this.#repo();
    const [data, settings, viewer, drafts] = await Promise.all([
      gitlabGraphql(host, `query($path:ID!,$iid:String!){project(fullPath:$path){mergeRequest(iid:$iid){${detailsFields}}}}`, { path, iid: String(number) }),
      this.#projectSettings(),
      this.#currentUser(),
      gitlabList(host, `${this.#base(path)}/merge_requests/${number}/draft_notes`, 1),
    ]);
    const mergeRequest = object(object(data['project'])['mergeRequest']);
    this.#rememberId(number, mergeRequest['id']);
    return parseDetails(host, mergeRequest, settings, viewer, drafts.length);
  }

  async threads(number: number): Promise<readonly RemoteThread[]> {
    const { host, path } = await this.#repo();
    const [discussions, rest, drafts, viewer, head] = await Promise.all([
      this.#discussions(number),
      gitlabList(host, `${this.#base(path)}/merge_requests/${number}/discussions`),
      gitlabList(host, `${this.#base(path)}/merge_requests/${number}/draft_notes`, 1),
      this.#currentUser(),
      gitlabGraphql(host, 'query($path:ID!,$iid:String!){project(fullPath:$path){mergeRequest(iid:$iid){id webUrl diffRefs{headSha}}}}', { path, iid: String(number) }),
    ]);
    const mergeRequest = object(object(head['project'])['mergeRequest']);
    for (const discussion of discussions) this.#threadOwners.set(text(object(discussion)['id']), text(mergeRequest['id']));
    const url = text(mergeRequest['webUrl']);
    const login = text(viewer['username']);
    return [
      ...parseThreads(host, discussions, lineRanges(rest), text(object(mergeRequest['diffRefs'])['headSha']), login, url),
      ...parseDraftThreads(drafts, viewer, host, url),
    ];
  }

  async overview(number: number): Promise<{ readonly details: ChangeRequestDetails; readonly threads: readonly RemoteThread[] }> {
    const [details, threads] = await Promise.all([this.details(number), this.threads(number)]);
    return { details, threads };
  }

  async #discussions(number: number): Promise<readonly unknown[]> {
    const { host, path } = await this.#repo();
    const found: unknown[] = [];
    let after: string | null = null;
    for (let page = 0; page < 30; page++) {
      const data = await gitlabGraphql(host, `query($path:ID!,$iid:String!,$after:String){project(fullPath:$path){mergeRequest(iid:$iid){${discussionsField}}}}`,
        { path, iid: String(number), after });
      const connection = object(object(object(data['project'])['mergeRequest'])['discussions']);
      found.push(...list(connection['nodes']));
      const info = object(connection['pageInfo']);
      if (info['hasNextPage'] !== true) break;
      after = text(info['endCursor']);
    }
    return found;
  }

  async replyToThread(threadId: string, body: string): Promise<void> {
    const noteable = this.#threadOwners.get(threadId);
    if (noteable === undefined) throw new Error('Load the MR\'s threads before replying.');
    await this.#mutate('createNote', 'mutation($noteable:NoteableID!,$discussion:DiscussionID!,$body:String!){createNote(input:{noteableId:$noteable,discussionId:$discussion,body:$body}){errors}}',
      { noteable, discussion: threadId, body });
  }

  async resolveThread(threadId: string, resolved: boolean): Promise<void> {
    await this.#mutate('discussionToggleResolve', 'mutation($id:DiscussionID!,$resolve:Boolean!){discussionToggleResolve(input:{id:$id,resolve:$resolve}){errors}}', { id: threadId, resolve: resolved });
  }

  async deleteComment(commentId: string): Promise<void> {
    if (commentId.startsWith('draft:')) {
      const { path } = await this.#repo();
      const draft = commentId.slice('draft:'.length);
      const mergeRequest = await this.#mergeRequestOfDraft(path, draft);
      await this.#rest(`merge_requests/${mergeRequest}/draft_notes/${encodeURIComponent(draft)}`, 'DELETE');
      return;
    }
    await this.#mutate('destroyNote', 'mutation($id:NoteID!){destroyNote(input:{id:$id}){errors}}', { id: commentId });
  }

  /** Draft ids are unique per project, but the REST path needs the MR, so find the open MR that holds it. */
  async #mergeRequestOfDraft(path: string, draft: string): Promise<number> {
    const { host } = await this.#repo();
    for (const mergeRequest of await gitlabList(host, `${this.#base(path)}/merge_requests?state=opened&scope=all`, 3)) {
      const iid = Number(object(mergeRequest)['iid']);
      const drafts = await gitlabList(host, `${this.#base(path)}/merge_requests/${iid}/draft_notes`, 1);
      if (drafts.some((entry) => String(object(entry)['id']) === draft)) return iid;
    }
    throw new Error('GitLab has no such draft comment.');
  }

  /** Publish the viewer's drafts with the review's state; GitLab records approval apart from the review, so approving also approves the MR. */
  async submitReview(number: number, event: ReviewEvent, body: string): Promise<void> {
    if (body.trim() !== '') await this.addComment(number, body);
    const state = event === 'requestChanges' ? 'requested_changes' : 'reviewed';
    await this.#rest(`merge_requests/${number}/draft_notes/bulk_publish`, 'POST', { reviewer_state: state });
    if (event === 'approve') await this.#rest(`merge_requests/${number}/approve`, 'POST');
    if (event === 'requestChanges') {
      const { path } = await this.#repo();
      await this.#mutate('mergeRequestRequestChanges', 'mutation($path:ID!,$iid:String!){mergeRequestRequestChanges(input:{projectPath:$path,iid:$iid}){errors}}', { path, iid: String(number) });
    }
  }

  async merge(number: number, method: MergeMethod, message: MergeMessage = {}): Promise<void> {
    await this.#rest(`merge_requests/${number}/merge`, 'PUT', mergeBody(method, message));
  }

  async editPullRequest(number: number, edit: ChangeRequestEdit): Promise<void> {
    const body: Record<string, unknown> = {};
    if (edit.title !== undefined) {
      // GitLab keeps draft state in the title, so a new title without the prefix would publish the draft.
      const draft = object(await this.#rest(`merge_requests/${number}`, 'GET'))['draft'] === true;
      body['title'] = draft ? `Draft: ${edit.title.replace(draftPrefix, '')}` : edit.title;
    }
    if (edit.body !== undefined) body['description'] = edit.body;
    if (edit.state !== undefined) body['state_event'] = edit.state === 'open' ? 'reopen' : 'close';
    if (edit.labels !== undefined) body['labels'] = edit.labels.join(',');
    if (edit.assignees !== undefined) body['assignee_ids'] = edit.assignees.length === 0 ? [0] : await this.#userIds(edit.assignees);
    if (edit.milestone !== undefined) body['milestone_id'] = edit.milestone ?? 0;
    await this.#rest(`merge_requests/${number}`, 'PUT', body);
  }

  async setDraft(number: number, draft: boolean): Promise<void> {
    const { path } = await this.#repo();
    await this.#mutate('mergeRequestSetDraft', 'mutation($path:ID!,$iid:String!,$draft:Boolean!){mergeRequestSetDraft(input:{projectPath:$path,iid:$iid,draft:$draft}){errors}}',
      { path, iid: String(number), draft });
  }

  /** Teams have no GitLab counterpart, so only users are asked; asking someone who already reviewed asks them again. */
  async requestReviewers(number: number, reviewers: ReviewerSet): Promise<void> {
    const { host, path } = await this.#repo();
    const current = nodes(object(object(object(await gitlabGraphql(host, 'query($path:ID!,$iid:String!){project(fullPath:$path){mergeRequest(iid:$iid){reviewers{nodes{id username}}}}}',
      { path, iid: String(number) }))['project'])['mergeRequest'])['reviewers']);
    const known = new Map(current.map((user) => [text(user['username']), text(user['id'])]));
    const added = reviewers.users.filter((user) => !known.has(user));
    if (added.length > 0) {
      await this.#mutate('mergeRequestSetReviewers', 'mutation($path:ID!,$iid:String!,$users:[String!]!){mergeRequestSetReviewers(input:{projectPath:$path,iid:$iid,reviewerUsernames:$users,operationMode:APPEND}){errors}}',
        { path, iid: String(number), users: added });
    }
    for (const user of reviewers.users.filter((name) => known.has(name))) {
      await this.#mutate('mergeRequestReviewerRereview', 'mutation($path:ID!,$iid:String!,$user:UserID!){mergeRequestReviewerRereview(input:{projectPath:$path,iid:$iid,userId:$user}){errors}}',
        { path, iid: String(number), user: known.get(user) });
    }
  }

  async removeReviewers(number: number, reviewers: ReviewerSet): Promise<void> {
    if (reviewers.users.length === 0) return;
    const { path } = await this.#repo();
    await this.#mutate('mergeRequestSetReviewers', 'mutation($path:ID!,$iid:String!,$users:[String!]!){mergeRequestSetReviewers(input:{projectPath:$path,iid:$iid,reviewerUsernames:$users,operationMode:REMOVE}){errors}}',
      { path, iid: String(number), users: reviewers.users });
  }

  async deleteBranch(branch: string): Promise<void> {
    await this.#rest(`repository/branches/${encodeURIComponent(branch)}`, 'DELETE');
  }

  async pickerOptions(): Promise<PickerOptions> {
    const { host, path } = await this.#repo();
    const base = this.#base(path);
    const [members, labels, milestones] = await Promise.all([
      gitlabList(host, `${base}/members/all`, 3),
      gitlabList(host, `${base}/labels`, 3),
      gitlabList(host, `${base}/milestones?state=active`, 1),
    ]);
    return {
      users: members.map((member) => text(object(member)['username'])).filter(Boolean),
      teams: [],
      labels: labels.map(object).flatMap((label) => {
        const color = /^#?([0-9a-f]{6})$/iu.exec(text(label['color']))?.[1];
        const description = text(label['description']).trim();
        return color === undefined ? [] : [description === '' ? { name: text(label['name']), color } : { name: text(label['name']), color, description }];
      }),
      milestones: milestones.map(object).map((milestone) => ({ number: Number(milestone['id']), title: text(milestone['title']) })),
    };
  }

  async search(query: string): Promise<readonly ChangeRequestSummary[]> {
    const viewer = text((await this.#currentUser())['username']);
    return await this.#mergeRequests({ ...searchFilters(query, viewer), first: 50 });
  }

  async openCount(): Promise<number> {
    const { host, path } = await this.#repo();
    const data = await gitlabGraphql(host, 'query($path:ID!){project(fullPath:$path){mergeRequests(state:opened){count}}}', { path });
    const count = object(object(data['project'])['mergeRequests'])['count'];
    if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) throw new Error('GitLab returned an invalid MR count.');
    return count;
  }

  async openPullRequests(numbers: readonly number[]): Promise<readonly ChangeRequestSummary[]> {
    const valid = numbers.filter((number) => Number.isSafeInteger(number) && number > 0);
    if (valid.length === 0) return [];
    return await this.#mergeRequests({ iids: valid.map(String), state: 'opened', first: 100 });
  }

  async pullRequest(number: number): Promise<ChangeRequestSummary | undefined> {
    if (!Number.isSafeInteger(number) || number <= 0) return undefined;
    return (await this.#mergeRequests({ iids: [String(number)], first: 1 }))[0];
  }

  async #mergeRequests(filters: Readonly<Record<string, unknown>>): Promise<readonly ChangeRequestSummary[]> {
    const { host, path } = await this.#repo();
    const data = await gitlabGraphql(host, `query($path:ID!,$state:MergeRequestState,$draft:Boolean,$authorUsername:String,$assigneeUsername:String,$reviewerUsername:String,
      $sourceBranches:[String!],$targetBranches:[String!],$labelName:[String],$search:String,$iids:[String!],$sort:MergeRequestSort,$first:Int){project(fullPath:$path){
      mergeRequests(state:$state,draft:$draft,authorUsername:$authorUsername,assigneeUsername:$assigneeUsername,reviewerUsername:$reviewerUsername,sourceBranches:$sourceBranches,
        targetBranches:$targetBranches,labelName:$labelName,search:$search,iids:$iids,sort:$sort,first:$first){nodes{${summaryFields}}}}}`, { path, ...filters });
    return parseSummaries(list(object(object(data['project'])['mergeRequests'])['nodes']));
  }

  async crossReferences(number: number): Promise<readonly unknown[]> {
    const { host, path } = await this.#repo();
    const notes = await gitlabList(host, `${this.#base(path)}/merge_requests/${number}/notes?activity_filter=only_activity`, 3);
    return crossReferenceNodes(notes, { path, number });
  }

  async linkedState(number: number): Promise<LinkedChangeRequestState | undefined> {
    const { host, path } = await this.#repo();
    const data = await gitlabGraphql(host, `query($path:ID!,$iid:String!){project(fullPath:$path){mergeRequest(iid:$iid){${linkedFields}}}}`, { path, iid: String(number) });
    return parseLinkedState(object(object(data['project'])['mergeRequest']));
  }

  async pullRequestForBranch(branch: string): Promise<ChangeRequestSummary | undefined> {
    return (await this.#mergeRequests({ sourceBranches: [branch], state: 'opened', first: 1 }))[0];
  }

  async createDraft(branch: string, title: string, body: string): Promise<{ readonly number: number; readonly url: string }> {
    const settings = await this.#projectSettings();
    // The `Draft:` prefix marks drafts on every GitLab version; the `draft` parameter needs 19.0.
    const created = object(await this.#rest('merge_requests', 'POST', { source_branch: branch, target_branch: text(settings['default_branch']), title: `Draft: ${title}`, description: body }));
    const number = created['iid'];
    if (!Number.isSafeInteger(number)) throw new Error('GitLab did not open the draft MR.');
    return { number: number as number, url: text(created['web_url']) };
  }

  async conversation(number: number): Promise<ChangeRequestConversation> {
    const { host, path } = await this.#repo();
    const [data, notes, settings, viewer, issues] = await Promise.all([
      gitlabGraphql(host, `query($path:ID!,$iid:String!){project(fullPath:$path){mergeRequest(iid:$iid){${conversationFields}}}}`, { path, iid: String(number) }),
      this.#notes(number),
      this.#projectSettings(),
      this.#currentUser(),
      gitlabList(host, `${this.#base(path)}/merge_requests/${number}/closes_issues`, 1).catch(() => []),
    ]);
    const mergeRequest = object(object(data['project'])['mergeRequest']);
    this.#rememberId(number, mergeRequest['id']);
    return parseConversation(host, mergeRequest, notes, settings, text(viewer['username']), issues);
  }

  async #notes(number: number): Promise<readonly unknown[]> {
    const { host, path } = await this.#repo();
    const found: unknown[] = [];
    let after: string | null = null;
    for (let page = 0; page < 10; page++) {
      const data = await gitlabGraphql(host, `query($path:ID!,$iid:String!,$after:String){project(fullPath:$path){mergeRequest(iid:$iid){
        notes(first:100,after:$after){pageInfo{hasNextPage endCursor} nodes{${noteFields} position{positionType}}}}}}`, { path, iid: String(number), after });
      const connection = object(object(object(data['project'])['mergeRequest'])['notes']);
      found.push(...list(connection['nodes']));
      const info = object(connection['pageInfo']);
      if (info['hasNextPage'] !== true) break;
      after = text(info['endCursor']);
    }
    return found;
  }

  async addComment(number: number, body: string): Promise<string> {
    const data = await this.#mutate('createNote', 'mutation($noteable:NoteableID!,$body:String!){createNote(input:{noteableId:$noteable,body:$body}){errors note{url}}}',
      { noteable: await this.#mergeRequestId(number), body });
    return text(object(data['note'])['url']);
  }

  async editComment(_kind: CommentKind, id: string, body: string): Promise<void> {
    await this.#mutate('updateNote', 'mutation($id:NoteID!,$body:String!){updateNote(input:{id:$id,body:$body}){errors}}', { id, body });
  }

  async deleteIssueComment(id: string): Promise<void> {
    await this.deleteComment(id);
  }

  async hideComment(): Promise<void> {
    throw new Error('GitLab cannot hide comments.');
  }

  async react(subjectId: string, content: ReactionContent, on: boolean): Promise<void> {
    const mutation = on ? 'awardEmojiAdd' : 'awardEmojiRemove';
    await this.#mutate(mutation, `mutation($id:AwardableID!,$name:String!){${mutation}(input:{awardableId:$id,name:$name}){errors}}`, { id: subjectId, name: emojiName(content) });
  }

  async discardPendingReview(number: number): Promise<void> {
    const { host, path } = await this.#repo();
    const drafts = await gitlabList(host, `${this.#base(path)}/merge_requests/${number}/draft_notes`, 3);
    if (drafts.length === 0) throw new Error('You have no pending review on this MR.');
    for (const draft of drafts) await this.#rest(`merge_requests/${number}/draft_notes/${String(object(draft)['id'])}`, 'DELETE');
  }

  async dismissReview(): Promise<void> {
    throw new Error('GitLab cannot dismiss another reviewer\'s review.');
  }

  async updateBranch(number: number, method: 'merge' | 'rebase'): Promise<void> {
    if (method !== 'rebase') throw new Error('GitLab can only rebase the source branch.');
    await this.#rest(`merge_requests/${number}/rebase`, 'PUT');
  }

  async enableAutoMerge(number: number, method: MergeMethod, message: MergeMessage): Promise<void> {
    await this.#rest(`merge_requests/${number}/merge`, 'PUT', { ...mergeBody(method, message), auto_merge: true });
  }

  async disableAutoMerge(number: number): Promise<void> {
    // `cancel_auto_merge` came in GitLab 19.5; older servers only know the earlier name.
    await this.#rest(`merge_requests/${number}/cancel_auto_merge`, 'POST').catch(async (error: unknown) => {
      if (!(error instanceof Error) || !error.message.includes('(404)')) throw error;
      await this.#rest(`merge_requests/${number}/cancel_merge_when_pipeline_succeeds`, 'POST');
    });
  }

  async enqueue(number: number): Promise<void> {
    const { path } = await this.#repo();
    await gitlabRequest((await this.#repo()).host, `${this.#base(path)}/merge_trains/merge_requests/${number}`, 'POST', { auto_merge: true });
  }

  async dequeue(number: number): Promise<void> {
    await this.disableAutoMerge(number);
  }

  /** GitLab's API reverts commits, not MRs, so revert the MR's merge commit on a new branch and open an MR for it. */
  async revert(number: number): Promise<{ readonly number: number; readonly url: string }> {
    const mergeRequest = object(await this.#rest(`merge_requests/${number}`, 'GET'));
    const commit = text(mergeRequest['merge_commit_sha']) || text(mergeRequest['squash_commit_sha']) || text(mergeRequest['sha']);
    if (!/^[a-f\d]{40,64}$/u.test(commit)) throw new Error('GitLab reports no merge commit for this MR.');
    const target = text(mergeRequest['target_branch']);
    const branch = `revert-${commit.slice(0, 8)}`;
    await this.#rest(`repository/branches?branch=${encodeURIComponent(branch)}&ref=${encodeURIComponent(target)}`, 'POST');
    await this.#rest(`repository/commits/${commit}/revert`, 'POST', { branch });
    const created = object(await this.#rest('merge_requests', 'POST', {
      source_branch: branch, target_branch: target, title: `Revert "${text(mergeRequest['title'])}"`, description: `Reverts !${number}`, remove_source_branch: true,
    }));
    if (!Number.isSafeInteger(created['iid'])) throw new Error('GitLab did not open the revert MR.');
    return { number: created['iid'] as number, url: text(created['web_url']) };
  }

  async restoreBranch(branch: string, oid: string): Promise<void> {
    if (!/^[a-f\d]{40,64}$/u.test(oid)) throw new Error('Unknown head commit.');
    await this.#rest(`repository/branches?branch=${encodeURIComponent(branch)}&ref=${oid}`, 'POST');
  }

  /** `runId` is the pipeline's id; GitLab retries its failed and canceled jobs. */
  async rerunFailedJobs(runId: number): Promise<void> {
    await this.#rest(`pipelines/${runId}/retry`, 'POST');
  }

  async approveWorkflowRun(): Promise<void> {
    throw new Error('GitLab has no API to approve pipelines from forks.');
  }

  async changeBase(number: number, base: string): Promise<void> {
    await this.#rest(`merge_requests/${number}`, 'PUT', { target_branch: base });
  }

  async branches(): Promise<readonly string[]> {
    const { host, path } = await this.#repo();
    return (await gitlabList(host, `${this.#base(path)}/repository/branches`)).map((branch) => text(object(branch)['name']));
  }

  async renderMarkdown(markdown: string): Promise<string> {
    const { host, path } = await this.#repo();
    const rendered = object(await gitlabRequest(host, 'markdown', 'POST', { text: markdown, gfm: true, project: path }));
    return absoluteHtml(host, rendered['html']);
  }

  async version(number: number, known?: ChangeRequestVersion): Promise<ChangeRequestVersion> {
    const { host, path } = await this.#repo();
    const polled = await gitlabPoll(host, `${this.#base(path)}/merge_requests/${number}`, known?.polled);
    if (polled === known?.polled) return known;
    const mergeRequest = object(polled.data);
    return { polled, head: text(mergeRequest['sha']), updatedAt: text(mergeRequest['updated_at']), baseBranch: text(mergeRequest['target_branch']) };
  }

  async listVersion(known?: ListVersion): Promise<ListVersion> {
    const { host, path } = await this.#repo();
    const polled = await gitlabPoll(host, `${this.#base(path)}/merge_requests?state=all&order_by=updated_at&sort=desc&per_page=1`, known?.polled);
    if (polled === known?.polled) return known;
    const latest = object(list(polled.data)[0]);
    return { polled, latest: `${String(latest['iid'] ?? '')} ${String(latest['updated_at'] ?? '')}` };
  }

  async #diffs(number: number): Promise<readonly unknown[]> {
    const { host, path } = await this.#repo();
    return await gitlabList(host, `${this.#base(path)}/merge_requests/${number}/diffs`, 30);
  }

  async #userIds(usernames: readonly string[]): Promise<number[]> {
    const { host } = await this.#repo();
    return await Promise.all(usernames.map(async (username) => {
      const found = object(list(await gitlabRequest(host, `users?username=${encodeURIComponent(username)}`, 'GET'))[0]);
      if (!Number.isSafeInteger(found['id'])) throw new Error(`GitLab has no user ${username}.`);
      return found['id'] as number;
    }));
  }

  #currentUser(): Promise<Record<string, unknown>> {
    this.#viewer ??= this.#repo().then(({ host }) => gitlabGraphql(host, 'query{currentUser{id username name avatarUrl}}', {})).then((data) => object(data['currentUser']));
    this.#viewer.catch(() => { this.#viewer = undefined; });
    return this.#viewer;
  }

  /** REST `/projects/:id`: merge method, squash option, default branch and the viewer's access level. */
  #projectSettings(): Promise<Record<string, unknown>> {
    this.#settings ??= this.#rest('', 'GET').then(object);
    this.#settings.catch(() => { this.#settings = undefined; });
    return this.#settings;
  }

  #rememberId(number: number, id: unknown): void {
    if (typeof id === 'string' && id !== '') this.#ids.set(number, Promise.resolve(id));
  }

  #mergeRequestId(number: number): Promise<string> {
    let id = this.#ids.get(number);
    if (id === undefined) {
      id = this.#repo().then(({ host, path }) => gitlabGraphql(host, 'query($path:ID!,$iid:String!){project(fullPath:$path){mergeRequest(iid:$iid){id}}}', { path, iid: String(number) }))
        .then((data) => text(object(object(data['project'])['mergeRequest'])['id']));
      id.catch(() => { this.#ids.delete(number); });
      this.#ids.set(number, id);
    }
    return id;
  }

  /** Run a mutation and fail with GitLab's own reasons, which mutations return as `errors` instead of failing. */
  async #mutate(name: string, mutation: string, variables: Readonly<Record<string, unknown>>): Promise<Record<string, unknown>> {
    const { host } = await this.#repo();
    const result = object((await gitlabGraphql(host, mutation, variables))[name]);
    const errors = list(result['errors']).map(text).filter(Boolean);
    if (errors.length > 0) throw new Error(`GitLab refused the request. ${errors.join(' ').slice(0, 400)}`);
    return result;
  }

  #base(path: string): string {
    return `projects/${encodeURIComponent(path)}`;
  }

  /** Call a REST endpoint under this project; an empty path is the project itself. */
  async #rest(path: string, method: 'GET' | 'POST' | 'PUT' | 'DELETE', body?: unknown): Promise<unknown> {
    const project = await this.#repo();
    const base = this.#base(project.path);
    return await gitlabRequest(project.host, path === '' ? base : `${base}/${path}`, method, body);
  }

  #repo(): Promise<GitLabRemote> {
    this.#project ??= this.#remoteConfig().then((config) => {
      const remote = pickGitLabRemote(config, isGitLabHost);
      if (remote === undefined) throw new Error('No GitLab remote found in this repository.');
      return remote;
    });
    return this.#project;
  }

  #remoteConfig(): Promise<string> {
    this.#remotes ??= git(this.workspaceRoot, ['config', '--get-regexp', '^remote\\.']).catch(() => '');
    return this.#remotes;
  }
}

function mergeBody(method: MergeMethod, message: MergeMessage): Record<string, unknown> {
  const text = [message.headline, message.body].filter((part) => part !== undefined && part !== '').join('\n\n');
  return { squash: method === 'squash', ...(text === '' ? {} : method === 'squash' ? { squash_commit_message: text } : { merge_commit_message: text }) };
}
