import type {
  ChangeRequestConversation, ChangeRequestDetails, ChangeRequestFile, ChangeRequestSummary, CheckExtras, ConversationComment, Label, LinkedChangeRequestState,
  MergeMethod, MergeState, ReactionContent, ReactionCount, RemoteThread, RepositoryPermission, TimelineItem,
} from '../../core/forge.js';
import { reactionContents } from '../../core/forge.js';
import { diffLines } from './position.js';

export function object(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export function list(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value as unknown[] : [];
}

export function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

export function nodes(value: unknown): readonly Record<string, unknown>[] {
  return list(object(value)['nodes']).map(object);
}

/** The number at the end of a global ID such as `gid://gitlab/Ci::Pipeline/42`. */
export function gidNumber(gid: unknown): number | undefined {
  const match = /\/(\d+)$/u.exec(text(gid));
  return match === null ? undefined : Number(match[1]);
}

/** GitLab sends avatars and links relative to the host. */
export function absolute(host: string, url: unknown): string {
  const value = text(url);
  return value.startsWith('/') && !value.startsWith('//') ? `https://${host}${value}` : value.startsWith('https://') ? value : '';
}

/** Point root-relative links and images in GitLab's HTML at the host, since the page is served from elsewhere. */
export function absoluteHtml(host: string, html: unknown): string {
  return text(html).replaceAll(/(\s(?:href|src|data-src))="\/(?!\/)/gu, `$1="https://${host}/`);
}

const reactionNames: Record<ReactionContent, string> = {
  THUMBS_UP: 'thumbsup', THUMBS_DOWN: 'thumbsdown', LAUGH: 'laughing', HOORAY: 'tada', CONFUSED: 'confused', HEART: 'heart', ROCKET: 'rocket', EYES: 'eyes',
};

export function emojiName(content: ReactionContent): string {
  return reactionNames[content];
}

/** Counts of the eight reactions GitHub also has; GitLab's other emoji have no place on the page. */
export function parseReactions(awards: unknown, viewer: string): readonly ReactionCount[] {
  const awarded = nodes(awards);
  return reactionContents.flatMap((content) => {
    const mine = awarded.filter((award) => award['name'] === reactionNames[content]);
    return mine.length === 0 ? [] : [{ content, count: mine.length, viewerReacted: mine.some((award) => object(award['user'])['username'] === viewer) }];
  });
}

export const summaryFields = `iid title webUrl draft sourceBranch targetBranch diffHeadSha createdAt updatedAt diffStatsSummary{additions deletions fileCount}
  author{username} project{fullPath} reviewers{nodes{username mergeRequestInteraction{reviewState}}}`;

type ReviewState = 'requested' | 'approved' | 'changes' | 'commented';

function reviewState(state: unknown): ReviewState {
  if (state === 'APPROVED') return 'approved';
  if (state === 'REQUESTED_CHANGES') return 'changes';
  if (state === 'REVIEWED') return 'commented';
  return 'requested';
}

/** The prefixes GitLab adds to a draft's title, which the page shows as a draft badge instead. */
export const draftPrefix = /^\s*(?:\[draft\]|\(draft\)|draft:|draft\s-)\s*/iu;

export function titleWithoutDraft(title: unknown): string {
  return text(title).replace(draftPrefix, '');
}

/** An MR from GraphQL in the sidebar's shape; `viewer` marks review requests that went to the viewer. */
export function parseSummary(node: Record<string, unknown>, viewer?: string): ChangeRequestSummary | undefined {
  const number = Number(node['iid']);
  if (!Number.isSafeInteger(number) || number <= 0) return undefined;
  const reviewers = nodes(node['reviewers']).map((reviewer) => ({ name: text(reviewer['username']), state: reviewState(object(reviewer['mergeRequestInteraction'])['reviewState']) }));
  const states = reviewers.map((reviewer) => reviewer.state);
  const review = states.includes('changes') ? 'changes' : states.includes('approved') ? 'approved' : states.includes('commented') ? 'commented' : undefined;
  const requested = reviewers.filter((reviewer) => reviewer.state === 'requested').map((reviewer) => ({ name: reviewer.name, team: false }));
  const stats = object(node['diffStatsSummary']);
  return {
    number,
    title: titleWithoutDraft(node['title']),
    url: text(node['webUrl']),
    author: text(object(node['author'])['username']) || 'ghost',
    draft: node['draft'] === true,
    headBranch: text(node['sourceBranch']),
    baseBranch: text(node['targetBranch']),
    ...(typeof node['diffHeadSha'] === 'string' ? { headOid: node['diffHeadSha'] } : {}),
    ...(review === undefined ? {} : { review }),
    ...(typeof node['createdAt'] === 'string' ? { createdAt: node['createdAt'] } : {}),
    ...(typeof node['updatedAt'] === 'string' ? { updatedAt: node['updatedAt'] } : {}),
    ...(typeof stats['additions'] === 'number' ? { changes: { additions: stats['additions'], deletions: Number(stats['deletions'] ?? 0), files: Number(stats['fileCount'] ?? 0) } } : {}),
    ...(requested.length === 0 ? {} : { requestedReviewers: requested }),
    ...(viewer !== undefined && requested.some((reviewer) => reviewer.name === viewer) ? { requestedVia: 'you' as const } : {}),
  };
}

export function parseSummaries(values: readonly unknown[], viewer?: string): readonly ChangeRequestSummary[] {
  return values.map(object).flatMap((node) => parseSummary(node, viewer) ?? []);
}

/** Files from REST `/diffs`, counting added and removed lines from each diff since GitLab reports no counts. */
export function parseFiles(diffs: readonly unknown[]): readonly ChangeRequestFile[] {
  return diffs.map(object).map((file) => {
    const lines = diffLines(text(file['diff']));
    return {
      path: text(file['new_path']) || text(file['old_path']),
      additions: lines.filter((line) => line.kind === 'added').length,
      deletions: lines.filter((line) => line.kind === 'removed').length,
      change: file['new_file'] === true ? 'added' : file['deleted_file'] === true ? 'deleted' : file['renamed_file'] === true ? 'renamed' : 'modified',
    };
  });
}

export const detailsFields = `id iid title description descriptionHtml state draft webUrl sourceBranch targetBranch diffHeadSha detailedMergeStatus conflicts
  forceRemoveSourceBranch sourceBranchExists author{username} sourceProject{fullPath} targetProject{fullPath}
  labels{nodes{title color description}} assignees{nodes{username}} milestone{id title}
  reviewers{nodes{id username mergeRequestInteraction{reviewState}}} approvedBy{nodes{username}}
  userPermissions{adminMergeRequest canMerge canApprove updateMergeRequest pushToSourceBranch removeSourceBranch}
  headPipeline{id status jobs{nodes{name status allowFailure detailedStatus{detailsPath}}}}`;

function labelColor(color: unknown): string | undefined {
  const match = /^#?([0-9a-f]{6})$/iu.exec(text(color));
  return match?.[1];
}

function parseLabels(labels: unknown): readonly Label[] {
  return nodes(labels).flatMap((label) => {
    const color = labelColor(label['color']);
    const description = text(label['description']).trim();
    return color === undefined ? [] : [description === '' ? { name: text(label['title']), color } : { name: text(label['title']), color, description }];
  });
}

const pendingJobs = new Set(['CREATED', 'WAITING_FOR_RESOURCE', 'PREPARING', 'WAITING_FOR_CALLBACK', 'PENDING', 'RUNNING', 'SCHEDULED']);

function checkState(job: Record<string, unknown>): 'success' | 'failure' | 'pending' | 'neutral' {
  const status = text(job['status']);
  if (status === 'SUCCESS') return 'success';
  if (status === 'FAILED') return job['allowFailure'] === true ? 'neutral' : 'failure';
  return pendingJobs.has(status) ? 'pending' : 'neutral';
}

function pipelineState(status: unknown): 'success' | 'failure' | 'pending' | undefined {
  const value = text(status);
  if (value === 'SUCCESS') return 'success';
  if (value === 'FAILED') return 'failure';
  return pendingJobs.has(value) ? 'pending' : undefined;
}

/** The project's merge settings from REST `/projects/:id`: one merge method, plus squash unless the project forbids it. */
export function mergeMethods(project: Record<string, unknown>): readonly MergeMethod[] {
  const squash = text(project['squash_option']);
  if (squash === 'always') return ['squash'];
  const base: MergeMethod = project['merge_method'] === 'merge' ? 'merge' : 'rebase';
  return squash === 'never' ? [base] : [base, 'squash'];
}

export function parseDetails(host: string, mergeRequest: Record<string, unknown>, project: Record<string, unknown>, viewer: Record<string, unknown>, drafts: number): ChangeRequestDetails {
  const login = text(viewer['username']);
  const permissions = object(mergeRequest['userPermissions']);
  const source = text(object(mergeRequest['sourceProject'])['fullPath']);
  const target = text(object(mergeRequest['targetProject'])['fullPath']);
  const status = text(mergeRequest['detailedMergeStatus']);
  const reviewers = nodes(mergeRequest['reviewers']).map((reviewer) => ({ name: text(reviewer['username']), state: reviewState(object(reviewer['mergeRequestInteraction'])['reviewState']) }));
  const approvers = nodes(mergeRequest['approvedBy']).map((user) => text(user['username'])).filter((name) => !reviewers.some((reviewer) => reviewer.name === name));
  const milestone = object(mergeRequest['milestone']);
  const milestoneId = gidNumber(milestone['id']);
  const pipeline = object(mergeRequest['headPipeline']);
  return {
    bodyHtml: absoluteHtml(host, mergeRequest['descriptionHtml']),
    title: titleWithoutDraft(mergeRequest['title']),
    body: text(mergeRequest['description']),
    open: mergeRequest['state'] === 'opened',
    merged: mergeRequest['state'] === 'merged',
    draft: mergeRequest['draft'] === true,
    canEdit: permissions['updateMergeRequest'] === true,
    branchDeletable: source === target && mergeRequest['sourceBranchExists'] === true && mergeRequest['forceRemoveSourceBranch'] !== true && permissions['removeSourceBranch'] === true,
    labels: parseLabels(mergeRequest['labels']),
    assignees: nodes(mergeRequest['assignees']).map((user) => text(user['username'])),
    mergeable: mergeRequest['conflicts'] === true ? 'no' : ['CHECKING', 'UNCHECKED', 'PREPARING'].includes(status) ? 'unknown' : 'yes',
    ...(source !== '' && source !== target ? { headRepository: source } : {}),
    viewerIsAuthor: text(object(mergeRequest['author'])['username']) === login,
    viewerAvatarUrl: absolute(host, viewer['avatarUrl']),
    ...(text(viewer['name']) === '' ? {} : { viewerName: text(viewer['name']) }),
    ...(drafts > 0 ? { pendingComments: drafts } : {}),
    mergeMethods: mergeMethods(project),
    reviewers: [...reviewers, ...approvers.map((name) => ({ name, state: 'approved' as const }))],
    checks: nodes(object(pipeline['jobs'])).map((job) => {
      const url = absolute(host, object(job['detailedStatus'])['detailsPath']);
      return { name: text(job['name']), state: checkState(job), ...(url === '' ? {} : { url }) };
    }),
    ...(milestoneId === undefined ? {} : { milestone: { number: milestoneId, title: text(milestone['title']) } }),
  };
}

function comment(host: string, note: Record<string, unknown>, viewer: string): ConversationComment {
  const author = object(note['author']);
  const permissions = object(note['userPermissions']);
  const url = text(note['url']);
  return {
    id: text(note['id']),
    author: text(author['username']) || 'ghost',
    ...(text(author['name']) === '' ? {} : { authorName: text(author['name']) }),
    avatarUrl: absolute(host, author['avatarUrl']),
    createdAt: text(note['createdAt']),
    bodyHtml: absoluteHtml(host, note['bodyHtml']),
    body: text(note['body']),
    ...(url === '' ? {} : { url }),
    canEdit: permissions['adminNote'] === true,
    canDelete: permissions['adminNote'] === true,
    canHide: false,
    canReact: permissions['awardEmoji'] === true,
    edited: typeof note['lastEditedAt'] === 'string' && note['lastEditedAt'] !== note['createdAt'],
    reactions: parseReactions(note['awardEmoji'], viewer),
  };
}

export const noteFields = 'id body bodyHtml createdAt lastEditedAt url system author{username name avatarUrl} userPermissions{adminNote awardEmoji} awardEmoji{nodes{name user{username}}}';
export const discussionsField = `discussions(first:100,after:$after){pageInfo{hasNextPage endCursor} nodes{id resolvable resolved
  notes{nodes{${noteFields} position{positionType oldPath newPath oldLine newLine diffRefs{headSha}}}}}}`;

/** Line ranges from REST `/discussions`, which GraphQL leaves out, by the discussion's hex id. */
export function lineRanges(discussions: readonly unknown[]): ReadonlyMap<string, { readonly start: number; readonly end: number }> {
  const ranges = new Map<string, { start: number; end: number }>();
  for (const discussion of discussions.map(object)) {
    const range = object(object(object(list(discussion['notes'])[0])['position'])['line_range']);
    const at = (point: unknown): number | undefined => {
      const value = object(point);
      const line = value['type'] === 'old' ? value['old_line'] : value['new_line'] ?? value['old_line'];
      return typeof line === 'number' ? line : undefined;
    };
    const start = at(range['start']);
    const end = at(range['end']);
    if (start !== undefined && end !== undefined) ranges.set(text(discussion['id']), { start, end });
  }
  return ranges;
}

/** Diff threads from GraphQL discussions; `head` is the MR's current head, so threads written on an older one count as outdated. */
export function parseThreads(host: string, discussions: readonly unknown[], ranges: ReadonlyMap<string, { readonly start: number; readonly end: number }>, head: string, viewer: string, mergeRequestUrl: string): readonly RemoteThread[] {
  return discussions.map(object).flatMap((discussion): RemoteThread[] => {
    const notes = nodes(discussion['notes']);
    const first = notes[0];
    const position = object(first?.['position']);
    if (first === undefined || first['system'] === true || Object.keys(position).length === 0) return [];
    const id = text(discussion['id']);
    const right = typeof position['newLine'] === 'number';
    const line = Number(right ? position['newLine'] : position['oldLine'] ?? 1);
    const range = ranges.get(id.slice(id.lastIndexOf('/') + 1));
    const file = position['positionType'] === 'file';
    return [{
      id,
      path: text(position['newPath']) || text(position['oldPath']),
      side: right || file ? 'RIGHT' : 'LEFT',
      startLine: file ? 1 : range?.start ?? line,
      endLine: file ? 1 : range?.end ?? line,
      outdated: text(object(position['diffRefs'])['headSha']) !== head,
      resolved: discussion['resolved'] === true,
      url: text(first['url']) || mergeRequestUrl,
      pending: false,
      comments: notes.map((note) => ({ ...comment(host, note, viewer), pending: false })),
      ...(file ? { scope: 'file' as const } : {}),
    }];
  });
}

/** The viewer's draft notes as pending threads; replies to an existing discussion are left to it. */
export function parseDraftThreads(drafts: readonly unknown[], viewer: Record<string, unknown>, host: string, mergeRequestUrl: string): readonly RemoteThread[] {
  return drafts.map(object).flatMap((draft): RemoteThread[] => {
    const position = object(draft['position']);
    if (draft['discussion_id'] !== null && draft['discussion_id'] !== undefined) return [];
    if (typeof position['new_path'] !== 'string' && typeof position['old_path'] !== 'string') return [];
    const right = typeof position['new_line'] === 'number';
    const line = Number(right ? position['new_line'] : position['old_line'] ?? 1);
    const file = position['position_type'] === 'file';
    const range = lineRanges([{ id: '', notes: [{ position }] }]).get('');
    const id = `draft:${String(draft['id'])}`;
    const body = text(draft['note']);
    return [{
      id,
      path: text(position['new_path']) || text(position['old_path']),
      side: right || file ? 'RIGHT' : 'LEFT',
      startLine: file ? 1 : range?.start ?? line,
      endLine: file ? 1 : range?.end ?? line,
      outdated: false,
      resolved: false,
      url: mergeRequestUrl,
      pending: true,
      comments: [{
        id, author: text(viewer['username']), avatarUrl: absolute(host, viewer['avatarUrl']), createdAt: '', bodyHtml: '', body, canEdit: false, canDelete: true,
        canHide: false, canReact: false, edited: false, reactions: [], pending: true,
      }],
      ...(file ? { scope: 'file' as const } : {}),
    }];
  });
}

const blockedStates = new Set(['NOT_APPROVED', 'DISCUSSIONS_NOT_RESOLVED', 'CI_MUST_PASS', 'CI_STILL_RUNNING', 'DRAFT_STATUS', 'BLOCKED_STATUS', 'REQUESTED_CHANGES',
  'EXTERNAL_STATUS_CHECKS', 'JIRA_ASSOCIATION_MISSING', 'NOT_OPEN', 'MERGE_REQUEST_BLOCKED', 'MERGE_TIME', 'SECURITY_POLICY_VIOLATIONS', 'LOCKED_PATHS', 'LOCKED_LFS_FILES', 'TITLE_REGEX']);

export function mergeState(status: string): MergeState {
  if (status === 'MERGEABLE') return 'clean';
  if (status === 'CONFLICT') return 'dirty';
  if (status === 'NEED_REBASE') return 'behind';
  return blockedStates.has(status) ? 'blocked' : 'unknown';
}

/** GitLab's role levels as GitHub's permission names: Owner admin, Maintainer maintain, Developer write, Reporter triage, Guest and Planner read. */
export function permission(project: Record<string, unknown>): RepositoryPermission {
  const access = object(project['permissions']);
  const level = Math.max(Number(object(access['project_access'])['access_level'] ?? 0), Number(object(access['group_access'])['access_level'] ?? 0));
  if (level >= 50) return 'admin';
  if (level >= 40) return 'maintain';
  if (level >= 30) return 'write';
  if (level >= 20) return 'triage';
  return level >= 10 ? 'read' : 'none';
}

export const conversationFields = `id diffHeadSha detailedMergeStatus approved approvalsLeft approvalsRequired sourceBranchExists divergedFromTargetBranch shouldBeRebased
  autoMergeEnabled autoMergeStrategy availableAutoMergeStrategies mergeUser{username} squashOnMerge
  reviewers{nodes{username mergeRequestInteraction{reviewState}}}
  userPermissions{canMerge pushToSourceBranch readMergeRequest}
  awardEmoji{nodes{name user{username}}}
  headPipeline{id status jobs{nodes{name allowFailure}}}
  commits(first:100){nodes{sha title message authoredDate authorName author{username avatarUrl} authorGravatar}}`;

/** The first line of a system note, which GitLab writes as a sentence such as "added 1 commit". */
function eventText(body: string): string {
  return (body.split('\n').find((line) => line.trim() !== '') ?? '').replaceAll(/<[^>]*>/gu, '').trim();
}

/** The Conversation tab from GraphQL: notes outside diff threads as comments, system notes as events, and commits, oldest first. */
export function parseConversation(host: string, mergeRequest: Record<string, unknown>, notes: readonly unknown[], project: Record<string, unknown>, viewer: string, closesIssues: readonly unknown[]): ChangeRequestConversation {
  const timeline: (TimelineItem & { readonly createdAt: string })[] = [];
  for (const note of notes.map(object)) {
    if (Object.keys(object(note['position'])).length > 0) continue;
    const author = object(note['author']);
    if (note['system'] === true) {
      timeline.push({ kind: 'event', id: text(note['id']), actor: text(author['username']), avatarUrl: absolute(host, author['avatarUrl']), createdAt: text(note['createdAt']), text: eventText(text(note['body'])) });
    } else {
      timeline.push({ ...comment(host, note, viewer), kind: 'comment' });
    }
  }
  for (const commit of nodes(mergeRequest['commits'])) {
    const author = object(commit['author']);
    timeline.push({
      kind: 'commit', id: text(commit['sha']), oid: text(commit['sha']), headline: text(commit['title']), message: text(commit['message']),
      author: text(author['username']) || text(commit['authorName']), avatarUrl: absolute(host, author['avatarUrl']) || text(commit['authorGravatar']), createdAt: text(commit['authoredDate']),
    });
  }
  timeline.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  const permissions = object(mergeRequest['userPermissions']);
  const strategies = list(mergeRequest['availableAutoMergeStrategies']).map(text);
  const reviewStates = nodes(mergeRequest['reviewers']).map((reviewer) => object(reviewer['mergeRequestInteraction'])['reviewState']);
  const reviewDecision = reviewStates.includes('REQUESTED_CHANGES') ? 'changes' as const
    : Number(mergeRequest['approvalsLeft'] ?? 0) > 0 ? 'required' as const
    : mergeRequest['approved'] === true && Number(mergeRequest['approvalsRequired'] ?? 0) > 0 ? 'approved' as const : undefined;
  const canMerge = permissions['canMerge'] === true;
  const autoMerge = mergeRequest['autoMergeEnabled'] === true;
  const pipeline = object(mergeRequest['headPipeline']);
  const runId = gidNumber(pipeline['id']);
  return {
    timeline,
    description: { id: text(mergeRequest['id']), reactions: parseReactions(mergeRequest['awardEmoji'], viewer), canReact: permissions['readMergeRequest'] === true },
    viewerLogin: viewer,
    permission: permission(project),
    merge: {
      state: mergeState(text(mergeRequest['detailedMergeStatus'])),
      ...(reviewDecision === undefined ? {} : { reviewDecision }),
      canUpdateBranch: (mergeRequest['divergedFromTargetBranch'] === true || mergeRequest['shouldBeRebased'] === true) && permissions['pushToSourceBranch'] === true,
      canBypass: false,
      ...(autoMerge ? { autoMerge: { method: mergeRequest['squashOnMerge'] === true ? 'squash' as const : 'merge' as const, enabledBy: text(object(mergeRequest['mergeUser'])['username']) } } : {}),
      canEnableAutoMerge: canMerge && !autoMerge && strategies.length > 0,
      canDisableAutoMerge: canMerge && autoMerge,
      autoMergeAllowed: strategies.length > 0,
      mergeQueue: strategies.some((strategy) => strategy.includes('merge_train')),
      headOid: text(mergeRequest['diffHeadSha']),
      headDeleted: mergeRequest['sourceBranchExists'] === false,
    },
    checks: nodes(object(pipeline['jobs'])).map((job): CheckExtras => ({ name: text(job['name']), required: job['allowFailure'] !== true, ...(runId === undefined ? {} : { runId }), annotations: [] })),
    linkedIssues: closesIssues.map(object).map((issue) => ({ number: Number(issue['iid']), title: text(issue['title']), url: text(issue['web_url']), open: issue['state'] === 'opened' })),
    reviewIds: {},
    commitDefaults: { squashTitle: 'PR_TITLE', squashBody: 'BLANK', mergeTitle: 'MERGE_MESSAGE', mergeBody: 'PR_TITLE' },
    awaitingApproval: [],
  };
}

export const linkedFields = 'iid title webUrl state draft sourceBranch diffHeadSha approved approvalsLeft headPipeline{status} reviewers{nodes{mergeRequestInteraction{reviewState}}} userPermissions{pushToSourceBranch}';

export function parseLinkedState(node: Record<string, unknown>): LinkedChangeRequestState | undefined {
  const number = Number(node['iid']);
  if (!Number.isSafeInteger(number) || number <= 0) return undefined;
  const checks = pipelineState(object(node['headPipeline'])['status']);
  const states = nodes(node['reviewers']).map((reviewer) => object(reviewer['mergeRequestInteraction'])['reviewState']);
  const review = states.includes('REQUESTED_CHANGES') ? 'changes' as const : Number(node['approvalsLeft'] ?? 0) > 0 ? 'required' as const : node['approved'] === true ? 'approved' as const : undefined;
  return {
    number,
    title: titleWithoutDraft(node['title']),
    url: text(node['webUrl']),
    state: node['state'] === 'merged' ? 'merged' : node['state'] === 'opened' ? 'open' : 'closed',
    draft: node['draft'] === true,
    headBranch: text(node['sourceBranch']),
    headOid: text(node['diffHeadSha']),
    ...(checks === undefined ? {} : { checks }),
    ...(review === undefined ? {} : { review }),
    canPush: object(node['userPermissions'])['pushToSourceBranch'] === true,
  };
}

/** Cross-references in the shape `core/linkedChanges.ts` reads from GitHub, from system notes such as "mentioned in merge request group/project!5". */
export function crossReferenceNodes(notes: readonly unknown[], self: { readonly path: string; readonly number: number }): readonly unknown[] {
  const found: unknown[] = [];
  for (const note of notes.map(object)) {
    if (note['system'] !== true) continue;
    const match = /^mentioned in merge request (?:([A-Za-z0-9_.\-/]+))?!(\d+)/u.exec(text(note['body']));
    if (match === null) continue;
    found.push({
      source: { number: Number(match[2]), repository: { nameWithOwner: match[1] ?? self.path } },
      target: { number: self.number, repository: { nameWithOwner: self.path } },
    });
  }
  return found;
}
