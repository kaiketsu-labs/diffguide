import { execFile } from 'node:child_process';
import type { Polled } from '../../core/forge.js';

/** What GitLab needs from the host: VS Code has no GitLab sign-in, so the host keeps a personal access token per GitLab host. */
export interface GitLabHost {
  /** The saved token for `host`; `prompt` asks the user for one when none is saved. */
  token(host: string, prompt: boolean): Promise<string | undefined>;
  /** Forget the saved token for `host` after GitLab refused it. */
  forgetToken(host: string): Promise<void>;
  /** Hosts besides gitlab.com that serve GitLab, from settings. */
  hosts(): readonly string[];
}

let host: GitLabHost | undefined;

/** Set once at startup, before any GitLab request. */
export function useGitLabHost(value: GitLabHost): void {
  host = value;
}

function gitLabHost(): GitLabHost {
  if (host === undefined) throw new Error('No GitLab host is set.');
  return host;
}

/** gitlab.com, the host `GITLAB_HOST` names, and hosts from settings. */
export function isGitLabHost(name: string): boolean {
  const lower = name.toLowerCase();
  return lower === 'gitlab.com' || lower === envHost() || (host?.hosts() ?? []).some((entry) => hostOf(entry) === lower);
}

function envHost(): string | undefined {
  const value = process.env['GITLAB_HOST'];
  return value === undefined || value === '' ? undefined : hostOf(value);
}

function hostOf(value: string): string | undefined {
  try {
    return new URL(value.includes('://') ? value : `https://${value}`).hostname.toLowerCase();
  } catch {
    return undefined;
  }
}

const requestTimeoutMs = 30_000;
const tokens = new Map<string, Promise<string>>();
let lastMissing = 'gitlab.com';

/** No usable GitLab token for this host; `signInToGitLab` fixes it. */
export class GitLabSignInRequired extends Error {
  constructor(readonly host: string, message = `Sign in to GitLab on ${host} to load merge requests.`) {
    super(message);
    lastMissing = host;
  }
}

/** `GITLAB_TOKEN` for its host, else the token saved in VS Code, else GitLab CLI's. */
function token(name: string): Promise<string> {
  let found = tokens.get(name);
  if (found === undefined) {
    found = (async () => {
      const fromEnv = process.env['GITLAB_TOKEN'];
      if (fromEnv !== undefined && fromEnv !== '' && (envHost() ?? 'gitlab.com') === name) return fromEnv;
      const accessToken = await gitLabHost().token(name, false) ?? await glabToken(name);
      if (accessToken === undefined) throw new GitLabSignInRequired(name);
      return accessToken;
    })();
    found.catch(() => { tokens.delete(name); });
    tokens.set(name, found);
  }
  return found;
}

/** VS Code started from the Dock lacks the shell's PATH, so also try Homebrew's install locations. */
const glabExecutables = ['glab', '/opt/homebrew/bin/glab', '/usr/local/bin/glab'];

/** The token GitLab CLI holds for `host`, or undefined when glab is missing or signed out there. */
async function glabToken(name: string): Promise<string | undefined> {
  for (const executable of glabExecutables) {
    const found = await new Promise<string | undefined>((resolve) => {
      execFile(executable, ['config', 'get', 'token', '--host', name], { timeout: 10_000 }, (error, stdout) => {
        resolve(error === null && stdout.trim() !== '' ? stdout.trim() : undefined);
      });
    });
    if (found !== undefined) return found;
  }
  return undefined;
}

/** Ask the user for a personal access token for `name`, or for the host that last needed one. */
export async function signInToGitLab(name = lastMissing): Promise<void> {
  tokens.delete(name);
  const accessToken = await gitLabHost().token(name, true);
  if (accessToken === undefined) throw new GitLabSignInRequired(name);
  tokens.set(name, Promise.resolve(accessToken));
}

/** Drop cached tokens, so the next request reads them again. */
export function forgetGitLabTokens(): void {
  tokens.clear();
}

export function restUrl(name: string, path: string): string {
  return `https://${name}/api/v4/${path}`;
}

/** Call GitLab's REST API as the user; the token goes only to the host's own API and redirects are refused. */
export async function gitlabRequest(name: string, path: string, method: 'GET' | 'POST' | 'PUT' | 'DELETE', body?: unknown): Promise<unknown> {
  const response = await send(name, restUrl(name, path), method, body);
  const text = await response.text();
  if (!response.ok) throw new Error(`GitLab request failed (${response.status}).${detail(text)}`);
  if (text === '') return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new Error('GitLab returned invalid data.');
  }
}

/** Every page of a REST list, up to `pages` pages of 100. */
export async function gitlabList(name: string, path: string, pages = 10): Promise<unknown[]> {
  const items: unknown[] = [];
  for (let page = 1; page <= pages; page++) {
    const separator = path.includes('?') ? '&' : '?';
    const response = await send(name, restUrl(name, `${path}${separator}per_page=100&page=${page}`), 'GET');
    const text = await response.text();
    if (!response.ok) throw new Error(`GitLab request failed (${response.status}).${detail(text)}`);
    const parsed = JSON.parse(text) as unknown;
    if (Array.isArray(parsed)) items.push(...(parsed as unknown[]));
    if ((response.headers.get('x-next-page') ?? '') === '') break;
  }
  return items;
}

/** Run a GraphQL request and return its `data`. */
export async function gitlabGraphql(name: string, query: string, variables: Readonly<Record<string, unknown>>): Promise<Record<string, unknown>> {
  const response = object(await gitlabRequestAt(name, `https://${name}/api/graphql`, { query, variables }));
  const errors = response['errors'];
  if (Array.isArray(errors) && errors.length > 0) {
    const message = (errors as unknown[]).map((error) => (typeof error === 'object' && error !== null ? (error as { message?: unknown }).message : undefined))
      .filter((value): value is string => typeof value === 'string').join(' ');
    throw new Error(`GitLab refused the request.${message ? ` ${redact(message).slice(0, 400)}` : ''}`);
  }
  return object(response['data']);
}

async function gitlabRequestAt(name: string, url: string, body: unknown): Promise<unknown> {
  const response = await send(name, url, 'POST', body);
  const text = await response.text();
  if (!response.ok) throw new Error(`GitLab request failed (${response.status}).${detail(text)}`);
  return JSON.parse(text) as unknown;
}

/** GET `path` again; returns `known` itself when GitLab answers 304. */
export async function gitlabPoll(name: string, path: string, known?: Polled): Promise<Polled> {
  const response = await send(name, restUrl(name, path), 'GET', undefined, known?.etag);
  if (response.status === 304 && known !== undefined) return known;
  if (!response.ok) throw new Error(`GitLab request failed (${response.status}).`);
  return { etag: response.headers.get('etag') ?? '', data: await response.json() as unknown };
}

async function send(name: string, url: string, method: string, body?: unknown, etag?: string): Promise<Response> {
  const accessToken = await token(name);
  const response = await fetch(url, {
    method,
    headers: {
      // Bearer works for personal access tokens and for the OAuth tokens glab saves.
      Authorization: `Bearer ${accessToken}`,
      'User-Agent': 'diffguide',
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(etag === undefined || etag === '' ? {} : { 'If-None-Match': etag }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    redirect: 'error',
    signal: AbortSignal.timeout(requestTimeoutMs),
  });
  if (response.status === 401) {
    tokens.delete(name);
    await gitLabHost().forgetToken(name);
    throw new GitLabSignInRequired(name, `GitLab on ${name} refused your token. Sign in to GitLab again.`);
  }
  return response;
}

function detail(text: string): string {
  try {
    const parsed = JSON.parse(text) as { message?: unknown; error?: unknown };
    const message = typeof parsed.message === 'string' ? parsed.message : typeof parsed.error === 'string' ? parsed.error
      : parsed.message === undefined ? '' : JSON.stringify(parsed.message);
    return message === '' ? '' : ` ${redact(message).slice(0, 600)}`;
  } catch {
    return '';
  }
}

function redact(text: string): string {
  return text.replaceAll(/gl(?:pat|oas|ptt|rt|cbt|imt|agent|ft|soat|ffct)-[A-Za-z\d_-]+/gu, '[credential]');
}

function object(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
