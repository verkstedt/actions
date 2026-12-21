import { enableAutoMerge, planAutoMerge } from './auto-merge.ts';
import { parseCodeowners } from './codeowners.ts';
import { commitChange, getErrorMessage } from './github.ts';
import { createLogger, formatFailureLog, formatFindingLog } from './log.ts';
import {
  chooseReviewers,
  CODEOWNERS_PATHS,
  describeReviewers,
  formatReviewerHandles,
  requestReviewersOneByOne,
  splitReviewers,
} from './reviewers.ts';
import type { RepoSnapshot } from './snapshot.ts';
import type {
  ActionFix,
  FileFix,
  Finding,
  GitHub,
  Logger,
  ReviewerSource,
} from './types.ts';

const WORKFLOW_LINK =
  'https://github.com/verkstedt/actions/blob/HEAD/repo-hygiene/';
/** Also how PRs from earlier runs are recognised. */
export const BRANCH_PREFIX = 'chore/repo-hygiene/';
export const PR_TITLE = 'chore: Repo hygiene';

export interface RunOptions {
  dryRun: boolean;
  runId: number;
  runAttempt: number;
  /**
   * Open a PR for `onlyWithOthers` fixes even when nothing else needs
   * one, instead of deferring them.
   */
  applyAllFixes?: boolean;
}

export interface Applied {
  findings: Array<Finding>;
  /** The rendered PR for the job summary, in a dry run. */
  preview: string | null;
}

type FileFinding = Finding & { fix: FileFix };
type ActionFinding = Finding & { fix: ActionFix };

const isPending = (f: Finding) => f.outcome === undefined;
const hasFileFix = (f: Finding): f is FileFinding => f.fix?.kind === 'file';
const hasActionFix = (f: Finding): f is ActionFinding =>
  f.fix?.kind === 'action';

function normalise(path: string): string {
  return path.replace(/^\//, '');
}

/** One entry per path, the last fix’s content winning. */
function collectFinalFiles(findings: Array<FileFinding>): Map<string, string> {
  const files = new Map<string, string>();
  for (const { fix } of findings) {
    files.set(normalise(fix.path), fix.content);
  }
  return files;
}

const REVIEWER_PARAGRAPHS: Partial<Record<ReviewerSource, string>> = {
  'codeowners-fallback':
    'Assigned people from CODEOWNERS as reviewers of this PR.',
  'contributors': 'Assigned repo contributors as reviewers of this PR.',
  'none': 'Could not determine who to assign as reviewers of this PR.',
};

function composePrBody(
  reviewerSource: ReviewerSource,
  describes: Array<string>,
  autoMerge: boolean,
): string {
  const mergeNote = autoMerge ? '' : ' Merge after approving.';
  const parts = [
    `> [!NOTE]\n> 🤖 Opened automatically by [repo-hygiene action from verkstedt/actions](${WORKFLOW_LINK}).${mergeNote}`,
  ];
  const paragraph = REVIEWER_PARAGRAPHS[reviewerSource];
  if (paragraph) {
    parts.push(paragraph);
  }
  parts.push('## What?', describes.map((d) => `- ${d}`).join('\n'));
  return parts.join('\n\n');
}

async function readCommittedCodeowners(snapshot: RepoSnapshot) {
  for (const path of CODEOWNERS_PATHS) {
    const file = await snapshot.readFileOnDefaultBranch(path);
    if (file) {
      return parseCodeowners(file.content);
    }
  }
  return [];
}

interface PrPlan {
  files: Map<string, string>;
  /** Code fence language per path, from the last fix for it. */
  langs: Map<string, string>;
  describes: Array<string>;
  reviewers: { users: Array<string>; teams: Array<string> };
  reviewerHandles: Array<string>;
  /** Whether to auto-merge, i.e. whether rulesets require a review. */
  autoMerge: boolean;
  body: string;
  /** `body` with the manual-merge note, for when auto-merge fails. */
  manualMergeBody: string;
}

function collectSuggestedReviewers(
  fileFindings: Array<FileFinding>,
  findings: Array<Finding>,
): Array<string> {
  return findings
    .filter(
      (f) => f.reviewers && (fileFindings.includes(f as FileFinding) || !f.fix),
    )
    .flatMap((f) => f.reviewers ?? []);
}

async function planPr(
  fileFindings: Array<FileFinding>,
  findings: Array<Finding>,
  snapshot: RepoSnapshot,
): Promise<PrPlan> {
  const { reviewerTokens, reviewerSource } = await chooseReviewers(
    snapshot.octokit,
    {
      org: snapshot.org,
      repo: snapshot.repo,
      suggested: collectSuggestedReviewers(fileFindings, findings),
      parsedLines: await readCommittedCodeowners(snapshot),
    },
  );
  const reviewers = splitReviewers(reviewerTokens);
  const describes = fileFindings.flatMap((f) => [
    f.fix.describe,
    ...(f.fix.warnings ?? []).map((w) => `⚠️ ${w}`),
  ]);
  let autoMerge = false;
  try {
    autoMerge = await planAutoMerge(snapshot);
  } catch (e) {
    snapshot.log.warning(
      `could not check whether to auto-merge: ${getErrorMessage(e)}`,
    );
  }
  return {
    files: collectFinalFiles(fileFindings),
    langs: new Map(
      fileFindings.map((f) => [normalise(f.fix.path), f.fix.lang]),
    ),
    describes,
    reviewers,
    reviewerHandles: formatReviewerHandles(snapshot.org, reviewers),
    autoMerge,
    body: composePrBody(reviewerSource, describes, autoMerge),
    manualMergeBody: composePrBody(reviewerSource, describes, false),
  };
}

async function renderFilePreview(
  path: string,
  content: string,
  plan: PrPlan,
  snapshot: RepoSnapshot,
): Promise<Array<string>> {
  const existing = await snapshot.readFileOnDefaultBranch(path);
  return [
    '',
    `**${path}** (${existing ? 'update' : 'create'}):`,
    '',
    `\`\`\`${plan.langs.get(path) ?? ''}`,
    content,
    '```',
  ];
}

async function renderPrPreview(
  plan: PrPlan,
  snapshot: RepoSnapshot,
): Promise<string> {
  const lines = [
    `### \`${snapshot.org}/${snapshot.repo}\`: ${PR_TITLE}`,
    '',
    'Reviewers:',
    '',
    plan.reviewerHandles.map((r) => `- ${r}`).join('\n') || '- (none)',
    '',
    ...(plan.autoMerge ? ['Auto-merge: would be enabled', ''] : []),
    '<details>',
    '<summary>Body and files</summary>',
    '',
    '<blockquote>',
    '',
    plan.body,
    '',
    '</blockquote>',
    '',
    '---',
  ];
  for (const [path, content] of plan.files) {
    lines.push(...(await renderFilePreview(path, content, plan, snapshot)));
  }
  lines.push('', '</details>', '');
  return lines.join('\n');
}

async function commitPlanFiles(
  plan: PrPlan,
  snapshot: RepoSnapshot,
  branch: string,
): Promise<void> {
  const { octokit, org, repo } = snapshot;
  for (const [path, content] of plan.files) {
    const existing = await snapshot.readFileOnDefaultBranch(path);
    await commitChange(octokit, {
      org,
      repo,
      branch,
      path,
      content,
      sha: existing?.sha,
    });
  }
}

async function openPr(
  plan: PrPlan,
  snapshot: RepoSnapshot,
  run: RunOptions,
): Promise<{ pr: GitHub.PullRequest; requested: Array<string> }> {
  const { octokit, org, repo, defaultBranch, headSha, log } = snapshot;
  // Run ID and attempt make every run use a fresh branch.
  const branch = `${BRANCH_PREFIX}${run.runId}-${run.runAttempt}`;
  await octokit.rest.git.createRef({
    owner: org,
    repo,
    ref: `refs/heads/${branch}`,
    sha: headSha,
  });
  await commitPlanFiles(plan, snapshot, branch);
  const pr = await octokit.rest.pulls.create({
    owner: org,
    repo,
    title: PR_TITLE,
    head: branch,
    base: defaultBranch,
    body: plan.body,
  });
  const requested = await requestReviewersOneByOne(octokit, {
    org,
    repo,
    pullNumber: pr.data.number,
    users: plan.reviewers.users,
    teams: plan.reviewers.teams,
    log,
  });
  log.info(`opened ${pr.data.html_url}`);
  return { pr: pr.data, requested };
}

function createActionOutcome(
  fix: ActionFix,
  result: Awaited<ReturnType<ActionFix['run']>>,
): Finding['outcome'] {
  if (typeof result === 'object') {
    return { status: 'none', detail: result.detail };
  }
  // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing -- An empty detail also falls back to the description.
  return { status: 'fixed', detail: result || fix.describe };
}

async function runAction(
  finding: ActionFinding,
  snapshot: RepoSnapshot,
  pr: GitHub.PullRequest | null,
  files: Record<string, string>,
): Promise<Finding['outcome']> {
  const { fix } = finding;
  if (fix.afterPr && !pr) {
    return { status: 'failed', detail: 'hygiene PR was not opened' };
  }
  try {
    const result = await fix.run({
      octokit: snapshot.octokit,
      org: snapshot.org,
      repo: snapshot.repo,
      pr,
      files,
      log: snapshot.log,
    });
    return createActionOutcome(fix, result);
  } catch (e) {
    return { status: 'failed', detail: getErrorMessage(e) };
  }
}

interface FileFixesApplied {
  pr: GitHub.PullRequest | null;
  /** Reviewers requested on `pr`; empty when no PR was opened. */
  requested: Array<string>;
  files: Record<string, string>;
  preview: string | null;
  plan?: PrPlan;
  /** Set when opening the PR failed; logged once by `applyFileFixes`. */
  prError?: string;
}

async function applyFileFixes(
  fileFindings: Array<FileFinding>,
  findings: Array<Finding>,
  snapshot: RepoSnapshot,
  run: RunOptions,
): Promise<FileFixesApplied> {
  if (fileFindings.length === 0) {
    return { pr: null, requested: [], files: {}, preview: null };
  }

  const plan = await planPr(fileFindings, findings, snapshot);
  const files = Object.fromEntries(plan.files);

  if (run.dryRun) {
    snapshot.log.info('Dry run, skipping PR creation');
    const preview = await renderPrPreview(plan, snapshot);
    for (const f of fileFindings) {
      f.outcome = { status: 'would-fix', detail: f.fix.describe };
    }
    return { pr: null, requested: [], files, preview };
  }

  try {
    const { pr, requested } = await openPr(plan, snapshot, run);
    for (const f of fileFindings) {
      f.outcome = {
        status: 'fixed',
        url: pr.html_url,
        detail: describeReviewers(requested),
      };
    }
    return { pr, requested, files, preview: null, plan };
  } catch (e) {
    const detail = getErrorMessage(e);
    snapshot.log.error(`could not open hygiene PR: ${detail}`);
    for (const f of fileFindings) {
      f.outcome = { status: 'failed', detail };
    }
    return { pr: null, requested: [], files, preview: null, prError: detail };
  }
}

/** The repo’s logger, under the finding’s check when it has one. */
function getFindingLogger(finding: Finding, snapshot: RepoSnapshot): Logger {
  return finding.check
    ? createLogger({ check: finding.check }, snapshot.log)
    : snapshot.log;
}

interface ActionFixesContext {
  snapshot: RepoSnapshot;
  run: RunOptions;
  pr: GitHub.PullRequest | null;
  files: Record<string, string>;
  /** See `FileFixesApplied.prError`. */
  prError?: string;
}

async function applyActionFixes(
  findings: Array<Finding>,
  { snapshot, run, pr, files, prError }: ActionFixesContext,
): Promise<void> {
  for (const finding of findings.filter(isPending).filter(hasActionFix)) {
    if (run.dryRun) {
      finding.outcome = { status: 'would-fix', detail: finding.fix.describe };
    } else {
      finding.outcome = await runAction(finding, snapshot, pr, files);
      // An `afterPr` failure after a failed PR open only repeats its error.
      const repeatsPrError = prError !== undefined && finding.fix.afterPr;
      if (finding.outcome?.status === 'failed' && !repeatsPrError) {
        getFindingLogger(finding, snapshot).error(
          formatFailureLog(finding, finding.outcome.detail),
        );
      }
    }
  }
}

/**
 * Turns on auto-merge for `pr`; when that fails, puts the manual-merge
 * note back into its body.
 */
async function enablePlannedAutoMerge(
  snapshot: RepoSnapshot,
  pr: GitHub.PullRequest,
  plan: PrPlan,
): Promise<void> {
  const { octokit, org, repo, log } = snapshot;
  try {
    await enableAutoMerge(snapshot, pr);
    log.info(`enabled auto-merge on ${pr.html_url}`);
  } catch (e) {
    log.warning(`could not enable auto-merge: ${getErrorMessage(e)}`);
    try {
      await octokit.rest.pulls.update({
        owner: org,
        repo,
        pull_number: pr.number,
        body: plan.manualMergeBody,
      });
    } catch (updateError) {
      log.warning(
        `could not restore the manual-merge note: ${getErrorMessage(updateError)}`,
      );
    }
  }
}

/**
 * Mark the file findings deferred when every one of them is
 * `onlyWithOthers`, unless `applyAllFixes` is set; returns the
 * ones left to apply.
 */
function dropLoneOnlyWithOthers(
  fileFindings: Array<FileFinding>,
  snapshot: RepoSnapshot,
  { applyAllFixes = false }: RunOptions,
): Array<FileFinding> {
  if (applyAllFixes || !fileFindings.every((f) => f.fix.onlyWithOthers)) {
    return fileFindings;
  }
  for (const f of fileFindings) {
    f.outcome = { status: 'deferred' };
    getFindingLogger(f, snapshot).info(
      `${f.summary}; will be applied once another fix opens a PR`,
    );
  }
  return [];
}

/**
 * A runner warning for a hygiene PR nobody was asked to review, so the
 * report lists it under Needs attention as well as under Opened PRs or
 * Previously opened PRs.
 */
export function createUnreviewedPrFinding(
  pr: GitHub.PullRequest,
  { repoSlug, summary }: { repoSlug: string; summary: string },
): Finding {
  return {
    repo: repoSlug,
    level: 'warning',
    summary,
    url: pr.html_url,
  };
}

/**
 * Give every finding an outcome: compose one PR from the file fixes
 * (or render it in a dry run), then run the action fixes, `afterPr`
 * ones with the PR. File fixes that are all `onlyWithOthers` are
 * deferred, unless `run.applyAllFixes` is set. Findings that
 * already carry an outcome are left as they are.
 */
export async function applyFixes(
  findings: Array<Finding>,
  snapshot: RepoSnapshot,
  run: RunOptions,
): Promise<Applied> {
  const fileFindings = dropLoneOnlyWithOthers(
    findings.filter(isPending).filter(hasFileFix),
    snapshot,
    run,
  );
  const { pr, requested, files, preview, prError, plan } = await applyFileFixes(
    fileFindings,
    findings,
    snapshot,
    run,
  );

  await applyActionFixes(findings, { snapshot, run, pr, files, prError });
  // After the action fixes, which may allow auto-merge in the repo settings.
  if (pr && plan?.autoMerge) {
    await enablePlannedAutoMerge(snapshot, pr, plan);
  }

  if (pr && requested.length === 0) {
    findings.push(
      createUnreviewedPrFinding(pr, {
        repoSlug: `${snapshot.org}/${snapshot.repo}`,
        summary: 'new hygiene PR has no reviewer assigned',
      }),
    );
  }

  for (const finding of findings.filter(isPending)) {
    finding.outcome = { status: 'none' };
    getFindingLogger(finding, snapshot)[finding.level](
      formatFindingLog(finding),
    );
  }
  return { findings, preview };
}
