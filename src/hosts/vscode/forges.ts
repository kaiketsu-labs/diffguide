import * as vscode from 'vscode';
import type { ChangeRequestLink, Forge } from '../../core/forge.js';
import { GitHubSignInRequired } from '../../forges/github/githubApi.js';
import { GitHubApiProvider } from '../../forges/github/provider.js';
import { parsePullRequestLink } from '../../forges/github/remotes.js';
import { type GitLabHost, GitLabSignInRequired } from '../../forges/gitlab/gitlabApi.js';
import { GitLabProvider } from '../../forges/gitlab/provider.js';
import { parseMergeRequestLink } from '../../forges/gitlab/remotes.js';

/** The checkout's code host: GitLab when a remote points at a GitLab host, else GitHub. */
export async function connectForge(root: string): Promise<Forge> {
  return await GitLabProvider.serves(root) ? await GitLabProvider.connect(root) : await GitHubApiProvider.connect(root);
}

export function forgetForges(): void {
  GitHubApiProvider.forget();
  GitLabProvider.forget();
}

/** A GitHub PR or GitLab MR link, or the short `owner/name#57` and `group/project!57` forms. */
export function parseChangeRequestLink(link: string): ChangeRequestLink | undefined {
  return parsePullRequestLink(link) ?? parseMergeRequestLink(link);
}

/** What the sidebar's sign-in row runs: a GitHub sign-in provider, or `gitlab:<host>`. */
export function signInTarget(error: unknown): string | undefined {
  if (error instanceof GitHubSignInRequired) return error.provider;
  if (error instanceof GitLabSignInRequired) return `gitlab:${error.host}`;
  return undefined;
}

const secretKey = (host: string): string => `diffGuide.gitlabToken.${host}`;

/** GitLab tokens in VS Code's secret storage, asked for once per host. */
export function vscodeGitLabHost(secrets: vscode.SecretStorage): GitLabHost {
  return {
    async token(host, prompt) {
      const saved = await secrets.get(secretKey(host));
      if (saved !== undefined && saved !== '') return saved;
      if (!prompt) return undefined;
      const entered = await vscode.window.showInputBox({
        title: `Sign in to GitLab on ${host}`,
        prompt: `Paste a personal access token with the "api" scope, from https://${host}/-/user_settings/personal_access_tokens`,
        password: true,
        ignoreFocusOut: true,
      });
      if (entered === undefined || entered.trim() === '') return undefined;
      await secrets.store(secretKey(host), entered.trim());
      return entered.trim();
    },
    async forgetToken(host) {
      await secrets.delete(secretKey(host));
    },
    hosts: () => vscode.workspace.getConfiguration('diffGuide').get<string[]>('gitlabHosts', []),
  };
}
