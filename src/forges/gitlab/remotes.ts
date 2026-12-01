import type { ChangeRequestLink } from '../../core/forge.js';

/** A GitLab project as a git remote names it; `path` keeps every group level, such as `group/sub/project`. */
export interface GitLabRemote {
  readonly host: string;
  readonly path: string;
}

const segment = /^[A-Za-z0-9_.-]+$/u;

/** Read a GitLab project from an HTTPS, SSH or scp-style remote URL. */
export function parseGitLabRemote(url: string): GitLabRemote | undefined {
  const match = /^(?:https?:\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/|ssh:\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/|[^@/:]+@([^/:]+):)(.+?)(?:\.git)?\/?$/u.exec(url.trim());
  const host = match?.[1] ?? match?.[2] ?? match?.[3];
  const parts = match?.[4]?.split('/') ?? [];
  if (host === undefined || parts.length < 2 || !parts.every((part) => segment.test(part)) || !segment.test(host)) return undefined;
  return { host: host.toLowerCase(), path: parts.join('/') };
}

/** Order GitLab CLI and GitHub CLI share when no default is set. */
const remotePriority = ['upstream', 'gitlab', 'origin'];

/** The project among `git config --get-regexp ^remote\.` lines whose host `isGitLab` accepts: upstream, gitlab, origin, then the rest. */
export function pickGitLabRemote(config: string, isGitLab: (host: string) => boolean): GitLabRemote | undefined {
  const remotes = new Map<string, string>();
  for (const line of config.split('\n')) {
    const match = /^remote\.(.+)\.url (.+)$/u.exec(line.trim());
    if (match?.[1] !== undefined && match[2] !== undefined && !remotes.has(match[1])) remotes.set(match[1], match[2]);
  }
  const rank = (remote: string): number => {
    const index = remotePriority.indexOf(remote);
    return index === -1 ? remotePriority.length : index;
  };
  for (const [, url] of [...remotes].sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b))) {
    const remote = parseGitLabRemote(url);
    if (remote !== undefined && isGitLab(remote.host)) return remote;
  }
  return undefined;
}

/** The git remote that points at `project`, usable as a fetch source; undefined when none does. */
export function gitLabRemoteName(config: string, project: GitLabRemote): string | undefined {
  for (const line of config.split('\n')) {
    const match = /^remote\.(.+)\.url (.+)$/u.exec(line.trim());
    const remote = match?.[2] === undefined ? undefined : parseGitLabRemote(match[2]);
    if (match?.[1] === undefined || match[1].startsWith('-') || remote === undefined) continue;
    if (remote.host === project.host && remote.path.toLowerCase() === project.path.toLowerCase()) return match[1];
  }
  return undefined;
}

/** Read an MR from a link such as `https://gitlab.com/group/sub/project/-/merge_requests/57/diffs`, or from `group/project!57`; `owner` holds every group level. */
export function parseMergeRequestLink(link: string): ChangeRequestLink | undefined {
  const trimmed = link.trim();
  const short = /^([A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+)!(\d+)$/u.exec(trimmed);
  const full = short === null ? /^(?:https?:\/\/)?([A-Za-z0-9.-]+)(?::\d+)?\/([A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+?)\/(?:-\/)?merge_requests\/(\d+)(?:[/?#].*)?$/u.exec(trimmed) : null;
  const path = short?.[1] ?? full?.[2];
  const digits = short?.[2] ?? full?.[3];
  if (path === undefined || digits === undefined) return undefined;
  const number = Number(digits);
  if (!Number.isSafeInteger(number) || number <= 0) return undefined;
  const cut = path.lastIndexOf('/');
  const owner = path.slice(0, cut);
  const name = path.slice(cut + 1);
  const host = full?.[1]?.toLowerCase();
  return host === undefined ? { owner, name, number } : { host, owner, name, number };
}
