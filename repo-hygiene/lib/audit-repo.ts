import {
  applyFixes,
  BRANCH_PREFIX,
  createUnreviewedPrFinding,
  type Applied,
  type RunOptions,
} from './apply-fixes.ts';
import { getErrorMessage, hasReviews } from './github.ts';
import { formatFindingLog } from './log.ts';
import { describeReviewers } from './reviewers.ts';
import { runChecks } from './run-checks.ts';
import { takeSnapshot } from './snapshot.ts';
import type { Check, Finding, GitHub, Logger, Octokit } from './types.ts';

export interface AuditOptions extends RunOptions {
  org: string;
  checks: Array<Check>;
  log: Logger;
}

/** Hygiene PRs from earlier runs still open on this very repo, not a fork. */
function findExistingHygienePrs(
  openPrs: Array<GitHub.PullRequest>,
  repoSlug: string,
): Array<GitHub.PullRequest> {
  return openPrs.filter(
    (pr) =>
      pr.user?.type === 'Bot' &&
      pr.head.ref.startsWith(BRANCH_PREFIX) &&
      pr.head.repo?.full_name.toLowerCase() === repoSlug.toLowerCase(),
  );
}

function listRequestedReviewers(
  pr: GitHub.PullRequest,
  org: string,
): Array<string> {
  return [
    ...(pr.requested_reviewers ?? []).map((u) => `@${u.login}`),
    ...(pr.requested_teams ?? []).map((t) => `@${org}/${t.slug}`),
  ];
}

function createSkippedFinding(
  pr: GitHub.PullRequest,
  org: string,
  repoSlug: string,
): Finding {
  return {
    repo: repoSlug,
    level: 'info',
    summary: 'hygiene PR already open',
    url: pr.html_url,
    outcome: {
      status: 'skipped',
      url: pr.html_url,
      detail: describeReviewers(listRequestedReviewers(pr, org)),
    },
  };
}

/**
 * Whether nobody is asked to review the PR and nobody has. Reviewers
 * drop off the requested ones once they review, hence the second
 * lookup. When reviews cannot be listed, assumes the PR is reviewed,
 * so a lookup failure does not raise a false alarm.
 */
async function isReviewerless(
  octokit: Octokit,
  {
    org,
    repo,
    pr,
    log,
  }: {
    org: string;
    repo: string;
    pr: GitHub.PullRequest;
    log: Logger;
  },
): Promise<boolean> {
  if (listRequestedReviewers(pr, org).length > 0) {
    return false;
  }
  try {
    return !(await hasReviews(octokit, { org, repo, pr }));
  } catch (e) {
    log.warning(
      `could not list reviews of ${pr.html_url}: ${getErrorMessage(e)}`,
    );
    return false;
  }
}

const DAY_MS = 24 * 60 * 60 * 1000;

const relativeTimeFormat = new Intl.RelativeTimeFormat('en', {
  numeric: 'auto',
});

/**
 * `opened today`, `opened yesterday` or `opened 12 days ago`; `null`
 * when the PR has no valid creation time.
 */
function describeAge(pr: GitHub.PullRequest): string | null {
  const created = Date.parse(pr.created_at ?? '');
  if (Number.isNaN(created)) {
    return null;
  }
  const days = Math.floor((Date.now() - created) / DAY_MS);
  return `opened ${relativeTimeFormat.format(-days, 'day')}`;
}

/**
 * Whether applying the fixes opens a hygiene PR (or renders one in a
 * dry run); mirrors `dropLoneOnlyWithOthers` in `applyFixes`.
 */
function willOpenPr(
  findings: Array<Finding>,
  { applyAllFixes = false }: RunOptions,
): boolean {
  return findings.some(
    (f) => f.fix?.kind === 'file' && (applyAllFixes || !f.fix.onlyWithOthers),
  );
}

/**
 * Audit one repo: snapshot it, skip PR-opening checks when a hygiene
 * PR is already open, run the checks and apply their fixes. Findings
 * marked `resolvedByHygienePr` are dropped when a hygiene PR is open
 * or about to be opened. Throws
 * when the snapshot cannot be taken or the open PRs cannot be listed.
 */
export async function auditRepo(
  octokit: Octokit,
  repoMeta: GitHub.RepoMeta,
  { org, checks, log, ...run }: AuditOptions,
): Promise<Applied> {
  const snapshot = await takeSnapshot(octokit, repoMeta, { org, log });
  const repoSlug = `${org}/${repoMeta.name}`;

  const existingPrs = findExistingHygienePrs(
    await snapshot.listOpenPrs(),
    repoSlug,
  );
  for (const pr of existingPrs) {
    log.info(`existing hygiene PR open (${pr.html_url})`);
  }
  const skipped: Array<Finding> = [];
  for (const pr of existingPrs) {
    skipped.push(createSkippedFinding(pr, org, repoSlug));
    const repo = repoMeta.name;
    if (await isReviewerless(octokit, { org, repo, pr, log })) {
      const unreviewed = createUnreviewedPrFinding(pr, {
        repoSlug,
        summary: ['hygiene PR still has no reviewer assigned', describeAge(pr)]
          .filter(Boolean)
          .join(', '),
      });
      unreviewed.outcome = { status: 'none' };
      log.warning(formatFindingLog(unreviewed));
      skipped.push(unreviewed);
    }
  }
  const toRun =
    existingPrs.length > 0 ? checks.filter((c) => !c.opensPr) : checks;

  const allFindings = await runChecks(toRun, snapshot);
  const hasHygienePr = existingPrs.length > 0 || willOpenPr(allFindings, run);
  const findings = hasHygienePr
    ? allFindings.filter((f) => !f.resolvedByHygienePr)
    : allFindings;
  const applied = await applyFixes(findings, snapshot, run);
  return {
    findings: [...skipped, ...applied.findings],
    preview: applied.preview,
  };
}
