import picomatch from 'picomatch';

import type { FileContent, GitHub, Octokit } from './types.ts';

/** The HTTP status of a failed Octokit request, or `undefined`. */
export function getHttpStatus(error: unknown): number | undefined {
  if (typeof error === 'object' && error !== null && 'status' in error) {
    const { status } = error;
    return typeof status === 'number' ? status : undefined;
  }
  return undefined;
}

/** The response content type of a failed Octokit request, or `undefined`. */
function getContentType(error: unknown): string | undefined {
  if (typeof error === 'object' && error !== null && 'response' in error) {
    const { response } = error as {
      response?: { headers?: Record<string, unknown> };
    };
    const contentType = response?.headers?.['content-type'];
    return typeof contentType === 'string'
      ? contentType.toLowerCase()
      : undefined;
  }
  return undefined;
}

/**
 * The message of whatever was thrown. When GitHub answers with an HTML
 * error page (e.g. a 5xx), Octokit puts the whole page in the message;
 * that is reduced to the HTTP status and the page title.
 */
export function getErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (!getContentType(error)?.startsWith('text/html')) {
    return message;
  }

  const title = /<title[^>]*>([^<]*)<\/title>/i
    .exec(message)?.[1]
    ?.replace(/\s+/g, ' ')
    .trim();
  const status = getHttpStatus(error);
  return [
    status ? `HTTP ${status}` : 'HTML error response',
    title ? `“${title}”` : undefined,
  ]
    .filter(Boolean)
    .join(': ');
}

/**
 * The first of `paths` that exists as a file, as `{ sha, path,
 * content }`, or `null`. Other `params` (owner, repo, ref) are passed
 * through to the contents API.
 */
export async function tryGetContent(
  octokit: Octokit,
  {
    paths,
    ...params
  }: { paths: Array<string>; owner: string; repo: string; ref?: string },
): Promise<FileContent | null> {
  for (const path of paths) {
    try {
      const res = await octokit.rest.repos.getContent({ ...params, path });
      if (!Array.isArray(res.data) && 'content' in res.data) {
        return {
          sha: res.data.sha,
          path: res.data.path,
          content: Buffer.from(res.data.content, 'base64').toString('utf8'),
        };
      }
    } catch (e) {
      if (getHttpStatus(e) !== 404) {
        throw e;
      }
    }
  }

  return null;
}

/** Commit `content` to `path` on `branch`; `sha` set means an update. */
export async function commitChange(
  octokit: Octokit,
  {
    org,
    repo,
    branch,
    path,
    content,
    sha,
  }: {
    org: string;
    repo: string;
    branch: string;
    path: string;
    content: string;
    sha?: string;
  },
): Promise<void> {
  await octokit.rest.repos.createOrUpdateFileContents({
    owner: org,
    repo,
    branch,
    path,
    message: sha ? `chore: Update ${path}` : `chore: Add ${path}`,
    content: Buffer.from(content, 'utf8').toString('base64'),
    sha,
  });
}

interface LineCommentParams {
  org: string;
  repo: string;
  pr: { number: number; head: { sha: string } };
  path: string;
  lineNumbers: Array<number>;
  body: string;
}

/** Leave one review comment spanning `lineNumbers` of `path` on the PR. */
export async function createLineComment(
  octokit: Octokit,
  { org, repo, pr, path, lineNumbers, body }: LineCommentParams,
): Promise<void> {
  const startLine = Math.min(...lineNumbers);
  const endLine = Math.max(...lineNumbers);
  const comment: {
    path: string;
    body: string;
    side: 'RIGHT';
    line: number;
    start_line?: number;
    start_side?: 'RIGHT';
  } = { path, body, side: 'RIGHT', line: endLine };
  if (startLine !== endLine) {
    comment.start_line = startLine;
    comment.start_side = 'RIGHT';
  }
  await octokit.rest.pulls.createReview({
    owner: org,
    repo,
    pull_number: pr.number,
    commit_id: pr.head.sha,
    event: 'COMMENT',
    comments: [comment],
  });
}

/**
 * Whether anyone but the PR’s author reviewed it. The author’s own
 * reviews are comments it left, like the hygiene bot’s line comments.
 */
export async function hasReviews(
  octokit: Octokit,
  { org, repo, pr }: { org: string; repo: string; pr: GitHub.PullRequest },
): Promise<boolean> {
  const reviews = await octokit.paginate(octokit.rest.pulls.listReviews, {
    owner: org,
    repo,
    pull_number: pr.number,
    per_page: 100,
  });
  return reviews.some((review) => review.user?.login !== pr.user?.login);
}

/** The App must be installed on every org repo, or the audit is partial. */
export async function assertAppSeesAllRepos(octokit: Octokit): Promise<void> {
  const inst = await octokit.request('GET /installation/repositories', {
    per_page: 1,
  });
  if (inst.data.repository_selection !== 'all') {
    throw new Error(
      `App has repository_selection='${inst.data.repository_selection}'; expected 'all'. Reconfigure the App’s repository access to “All repositories”.`,
    );
  }
}

/**
 * Org repos to audit: sources only, skipping archived, disabled and
 * empty ones, narrowed by `reposFilter` picomatch globs when given.
 * Every pattern must match at least one repo.
 */
export async function listTargetRepos(
  octokit: Octokit,
  { org, reposFilter }: { org: string; reposFilter: Array<string> },
): Promise<Array<GitHub.RepoMeta>> {
  const allRepos = await octokit.paginate(octokit.rest.repos.listForOrg, {
    org,
    type: 'sources',
    per_page: 100,
  });
  const targets = allRepos.filter(
    (r): r is typeof r & GitHub.RepoMeta =>
      !r.archived &&
      !r.disabled &&
      (r.size ?? 0) > 0 &&
      typeof r.default_branch === 'string',
  );
  if (reposFilter.length === 0) {
    return targets;
  }

  const matchers = reposFilter.map((pattern) => ({
    pattern,
    isMatch: picomatch(pattern, { dot: true }),
  }));
  const hitPatterns = new Set<string>();
  const matched = targets.filter((r) => {
    const hits = matchers.filter((m) => m.isMatch(r.name));
    hits.forEach((m) => hitPatterns.add(m.pattern));
    return hits.length > 0;
  });
  const missing = reposFilter.filter((p) => !hitPatterns.has(p));
  if (missing.length > 0) {
    throw new Error(
      missing
        .map(
          (p) =>
            `Requested repo pattern "${p}" matched no repos in ${org} (after filtering archived/disabled/fork/empty).`,
        )
        .join('\n'),
    );
  }
  return matched;
}
