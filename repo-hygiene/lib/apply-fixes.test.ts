import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { fakeLog } from './__fixtures__/log.ts';
import { createHttpError, listCallsTo } from './__fixtures__/octokit.ts';
import { fakeRepo, fakeSnapshot } from './__fixtures__/repo.ts';
import { applyFixes } from './apply-fixes.ts';
import type { ActionFix, FileFix, Finding } from './types.ts';

const run = { dryRun: false, runId: 123, runAttempt: 2 };

const file = (
  path: string,
  content: string,
  describeText = `write ${path}`,
): FileFix => ({
  kind: 'file',
  path,
  content,
  lang: 'yaml',
  describe: describeText,
});

const finding = (partial: Partial<Finding>): Finding => ({
  repo: 'org/r',
  level: 'info',
  summary: 'something',
  ...partial,
});

describe('applyFixes', () => {
  it('opens one PR with every accepted file fix and marks the findings fixed', async () => {
    const octokit = fakeRepo({ files: { CODEOWNERS: 'old\n' } });
    const snapshot = await fakeSnapshot({ octokit });
    snapshot.workingCopy.attach('.github/dependabot.yaml', 'version: 2\n');
    snapshot.workingCopy.attach('CODEOWNERS', 'old\nnew\n');
    const findings = [
      finding({
        summary: 'dependabot config missing',
        fix: file(
          '.github/dependabot.yaml',
          'version: 2\n',
          'created `.github/dependabot.yaml`',
        ),
      }),
      finding({
        summary: 'CODEOWNERS lacks owners',
        reviewers: ['@bob', '@org/devs'],
        fix: file(
          'CODEOWNERS',
          'old\nnew\n',
          'added 1 line(s) to `CODEOWNERS`',
        ),
      }),
    ];
    const result = await applyFixes(findings, snapshot, run);

    assert.deepEqual(listCallsTo(octokit, 'git.createRef'), [
      {
        owner: 'org',
        repo: 'r',
        ref: 'refs/heads/chore/repo-hygiene/123-2',
        sha: 'head',
      },
    ]);
    const commits = listCallsTo(octokit, 'repos.createOrUpdateFileContents');
    assert.deepEqual(
      commits.map((c) => [c.path, c.message, c.sha]),
      [
        [
          '.github/dependabot.yaml',
          'chore: Add .github/dependabot.yaml',
          undefined,
        ],
        ['CODEOWNERS', 'chore: Update CODEOWNERS', 'sha-CODEOWNERS'],
      ],
    );
    const [pr] = listCallsTo(octokit, 'pulls.create');
    assert.equal(pr.title, 'chore: Repo hygiene');
    assert.equal(pr.base, 'main');
    assert.equal(pr.head, 'chore/repo-hygiene/123-2');
    assert.doesNotMatch(pr.body, /Assigned/);
    assert.match(
      pr.body,
      /## What\?\n\n- created `\.github\/dependabot\.yaml`\n- added 1 line\(s\) to `CODEOWNERS`$/,
    );
    assert.deepEqual(
      listCallsTo(octokit, 'pulls.requestReviewers').map(
        (p) => p.reviewers ?? p.team_reviewers,
      ),
      [['bob'], ['devs']],
    );
    for (const f of result.findings) {
      assert.deepEqual(f.outcome, {
        status: 'fixed',
        url: 'https://p/42',
        detail: 'reviewers: @bob, @org/devs',
      });
    }
    assert.equal(result.preview, null);
  });

  it('enables auto-merge and drops the merge note when rulesets require a review', async () => {
    const octokit = fakeRepo({
      handlers: {
        'repos.getBranchRules': () => [
          {
            type: 'pull_request',
            parameters: { required_approving_review_count: 1 },
          },
        ],
      },
    });
    const snapshot = await fakeSnapshot({ octokit });
    snapshot.workingCopy.attach('x', '1');
    await applyFixes([finding({ fix: file('x', '1') })], snapshot, run);
    const body = listCallsTo(octokit, 'pulls.create')[0].body;
    assert.match(body, /Opened automatically/);
    assert.doesNotMatch(body, /Merge after approving/);
    const [mutation] = listCallsTo(octokit, 'graphql');
    assert.match(mutation.query, /enablePullRequestAutoMerge/);
    assert.match(mutation.query, /mergeMethod: MERGE/);
    assert.equal(mutation.id, 'PR_42');
  });

  it('keeps the merge note and skips auto-merge when no review is required', async () => {
    const octokit = fakeRepo({
      handlers: {
        'repos.getBranchRules': () => [
          {
            type: 'pull_request',
            parameters: { required_approving_review_count: 0 },
          },
        ],
      },
    });
    const snapshot = await fakeSnapshot({ octokit });
    snapshot.workingCopy.attach('x', '1');
    await applyFixes([finding({ fix: file('x', '1') })], snapshot, run);
    assert.match(
      listCallsTo(octokit, 'pulls.create')[0].body,
      /Merge after approving/,
    );
    assert.equal(listCallsTo(octokit, 'graphql').length, 0);
  });

  it('warns, restores the merge note and keeps the PR fixed when enabling auto-merge fails', async () => {
    const log = fakeLog();
    const octokit = fakeRepo({
      handlers: {
        'repos.getBranchRules': () => [
          {
            type: 'pull_request',
            parameters: { required_approving_review_count: 1 },
          },
        ],
        'graphql': () => {
          throw new Error('auto-merge not allowed');
        },
        'pulls.update': () => ({}),
      },
    });
    const snapshot = await fakeSnapshot({ log, octokit });
    snapshot.workingCopy.attach('x', '1');
    const result = await applyFixes(
      [finding({ fix: file('x', '1') })],
      snapshot,
      run,
    );
    assert.equal(result.findings[0].outcome?.status, 'fixed');
    assert.deepEqual(log.calls.warning, [
      'could not enable auto-merge: auto-merge not allowed',
    ]);
    assert.doesNotMatch(
      listCallsTo(octokit, 'pulls.create')[0].body,
      /Merge after approving/,
    );
    const [update] = listCallsTo(octokit, 'pulls.update');
    assert.equal(update.pull_number, 42);
    assert.match(update.body, /Merge after approving/);
  });

  it('warns and keeps the merge note when checking the rulesets fails', async () => {
    const log = fakeLog();
    const octokit = fakeRepo({
      handlers: {
        'repos.getBranchRules': () => {
          throw createHttpError(403);
        },
      },
    });
    const snapshot = await fakeSnapshot({ log, octokit });
    snapshot.workingCopy.attach('x', '1');
    const result = await applyFixes(
      [finding({ fix: file('x', '1') })],
      snapshot,
      run,
    );
    assert.equal(result.findings[0].outcome?.status, 'fixed');
    assert.match(
      listCallsTo(octokit, 'pulls.create')[0].body,
      /Merge after approving/,
    );
    assert.equal(listCallsTo(octokit, 'graphql').length, 0);
    assert.equal(log.calls.warning.length, 1);
    assert.match(
      log.calls.warning[0],
      /^could not check whether to auto-merge: /,
    );
  });

  it('warns when restoring the merge note fails too', async () => {
    const log = fakeLog();
    const octokit = fakeRepo({
      handlers: {
        'repos.getBranchRules': () => [
          {
            type: 'pull_request',
            parameters: { required_approving_review_count: 1 },
          },
        ],
        'graphql': () => {
          throw new Error('auto-merge not allowed');
        },
        'pulls.update': () => {
          throw new Error('forbidden');
        },
      },
    });
    const snapshot = await fakeSnapshot({ log, octokit });
    snapshot.workingCopy.attach('x', '1');
    const result = await applyFixes(
      [finding({ fix: file('x', '1') })],
      snapshot,
      run,
    );
    assert.equal(result.findings[0].outcome?.status, 'fixed');
    assert.deepEqual(log.calls.warning, [
      'could not enable auto-merge: auto-merge not allowed',
      'could not restore the manual-merge note: forbidden',
    ]);
  });

  it('falls back to CODEOWNERS owners, then contributors, and says so in the body', async () => {
    const octokit = fakeRepo({
      files: { 'docs/CODEOWNERS': '/docs/ @writer\n' },
    });
    const snapshot = await fakeSnapshot({ octokit });
    snapshot.workingCopy.attach('x', '1');
    await applyFixes([finding({ fix: file('x', '1') })], snapshot, run);
    assert.match(
      listCallsTo(octokit, 'pulls.create')[0].body,
      /Assigned people from CODEOWNERS/,
    );
    assert.deepEqual(
      listCallsTo(octokit, 'pulls.requestReviewers')[0].reviewers,
      ['writer'],
    );

    const octokit2 = fakeRepo();
    const snapshot2 = await fakeSnapshot({ octokit: octokit2 });
    snapshot2.workingCopy.attach('x', '1');
    await applyFixes([finding({ fix: file('x', '1') })], snapshot2, run);
    assert.match(
      listCallsTo(octokit2, 'pulls.create')[0].body,
      /Assigned repo contributors/,
    );
    assert.deepEqual(
      listCallsTo(octokit2, 'pulls.requestReviewers')[0].reviewers,
      ['alice'],
    );
  });

  it('adds a warning when the PR has no reviewer assigned', async () => {
    const octokit = fakeRepo({ contributors: [] });
    const snapshot = await fakeSnapshot({ octokit });
    snapshot.workingCopy.attach('x', '1');
    const result = await applyFixes(
      [finding({ fix: file('x', '1') })],
      snapshot,
      run,
    );
    assert.deepEqual(
      result.findings.map(({ level, summary, url, outcome }) => ({
        level,
        summary,
        url,
        outcome,
      })),
      [
        {
          level: 'info',
          summary: 'something',
          url: undefined,
          outcome: {
            status: 'fixed',
            url: 'https://p/42',
            detail: 'no reviewer assigned',
          },
        },
        {
          level: 'warning',
          summary: 'new hygiene PR has no reviewer assigned',
          url: 'https://p/42',
          outcome: { status: 'none' },
        },
      ],
    );
  });

  it('adds no warning when the PR has a reviewer', async () => {
    const octokit = fakeRepo();
    const snapshot = await fakeSnapshot({ octokit });
    snapshot.workingCopy.attach('x', '1');
    const result = await applyFixes(
      [finding({ fix: file('x', '1') })],
      snapshot,
      run,
    );
    assert.equal(result.findings.length, 1);
  });

  it('lists warnings as separate bullets in the body', async () => {
    const octokit = fakeRepo();
    const snapshot = await fakeSnapshot({ octokit });
    snapshot.workingCopy.attach('x', '1');
    await applyFixes(
      [finding({ fix: { ...file('x', '1'), warnings: ['merged things'] } })],
      snapshot,
      run,
    );
    assert.match(
      listCallsTo(octokit, 'pulls.create')[0].body,
      /## What\?\n\n- write x\n- ⚠️ merged things$/,
    );
  });

  it('renders the PR instead of opening it in a dry run', async () => {
    const octokit = fakeRepo();
    const snapshot = await fakeSnapshot({ octokit });
    snapshot.workingCopy.attach('.github/dependabot.yaml', 'version: 2\n');
    const result = await applyFixes(
      [
        finding({
          reviewers: ['@bob'],
          fix: file('.github/dependabot.yaml', 'version: 2\n', 'created it'),
        }),
        finding({
          summary: 'no reviewers',
          url: 'https://p/1',
          fix: {
            kind: 'action',
            describe: 'request @bob',
            run: async () => {
              throw new Error('must not run');
            },
          },
        }),
      ],
      snapshot,
      { ...run, dryRun: true },
    );
    assert.equal(listCallsTo(octokit, 'git.createRef').length, 0);
    assert.deepEqual(result.findings[0].outcome, {
      status: 'would-fix',
      detail: 'created it',
    });
    assert.deepEqual(result.findings[1].outcome, {
      status: 'would-fix',
      detail: 'request @bob',
    });
    assert.match(
      result.preview ?? '',
      /^### `org\/r`: chore: Repo hygiene\n\nReviewers:\n\n- @bob\n\n<details>\n<summary>Body and files<\/summary>\n\n<blockquote>\n\n/,
    );
    assert.match(
      result.preview ?? '',
      /<\/blockquote>\n\n---\n\n\*\*\.github\/dependabot\.yaml\*\* \(create\):\n\n```yaml\nversion: 2\n\n```\n\n<\/details>\n$/,
    );
  });

  it('says in a dry run that auto-merge would be enabled', async () => {
    const octokit = fakeRepo({
      handlers: {
        'repos.getBranchRules': () => [
          {
            type: 'pull_request',
            parameters: { required_approving_review_count: 1 },
          },
        ],
      },
    });
    const snapshot = await fakeSnapshot({ octokit });
    snapshot.workingCopy.attach('x', '1');
    const result = await applyFixes(
      [finding({ fix: file('x', '1') })],
      snapshot,
      { ...run, dryRun: true },
    );
    assert.match(
      result.preview ?? '',
      /\n\nAuto-merge: would be enabled\n\n<details>/,
    );
    assert.equal(listCallsTo(octokit, 'graphql').length, 0);
  });

  it('marks every file finding failed when the PR cannot be opened', async () => {
    const snapshot = await fakeSnapshot({
      handlers: {
        'pulls.create': () => {
          throw createHttpError(403, 'forbidden');
        },
      },
    });
    snapshot.workingCopy.attach('x', '1');
    const result = await applyFixes(
      [finding({ fix: file('x', '1') }), finding({ fix: file('y', '2') })],
      snapshot,
      run,
    );
    for (const f of result.findings) {
      assert.deepEqual(f.outcome, { status: 'failed', detail: 'forbidden' });
    }
  });

  it('logs a failed PR open once, not again per finding or afterPr action', async () => {
    const log = fakeLog();
    const snapshot = await fakeSnapshot({
      log,
      handlers: {
        'pulls.create': () => {
          throw createHttpError(403, 'forbidden');
        },
      },
    });
    snapshot.workingCopy.attach('x', '1');
    const afterPr: ActionFix = {
      kind: 'action',
      afterPr: true,
      describe: 'comment',
      run: async () => 'commented',
    };
    const result = await applyFixes(
      [
        finding({ fix: file('x', '1') }),
        finding({ fix: file('y', '2') }),
        finding({ fix: afterPr }),
      ],
      snapshot,
      run,
    );
    assert.deepEqual(log.calls.error, ['could not open hygiene PR: forbidden']);
    assert.deepEqual(
      result.findings.map((f) => f.outcome?.status),
      ['failed', 'failed', 'failed'],
    );
  });

  it('runs actions in isolation and maps their results to outcomes', async () => {
    const snapshot = await fakeSnapshot();
    const action = (runFn: ActionFix['run']): ActionFix => ({
      kind: 'action',
      describe: 'do it',
      run: runFn,
    });
    const result = await applyFixes(
      [
        finding({ fix: action(async () => 'done @a') }),
        finding({ fix: action(async () => undefined) }),
        finding({
          fix: action(async () => ({ fixed: false, detail: 'nobody' })),
        }),
        finding({
          fix: action(async () => {
            throw new Error('boom');
          }),
        }),
        finding({ summary: 'plain warning', level: 'warning' }),
      ],
      snapshot,
      run,
    );
    assert.deepEqual(
      result.findings.map((f) => f.outcome),
      [
        { status: 'fixed', detail: 'done @a' },
        { status: 'fixed', detail: 'do it' },
        { status: 'none', detail: 'nobody' },
        { status: 'failed', detail: 'boom' },
        { status: 'none' },
      ],
    );
  });

  it('passes the PR and final files to afterPr actions, and fails them without a PR', async () => {
    const snapshot = await fakeSnapshot();
    snapshot.workingCopy.attach('CODEOWNERS', 'a  @OWNER\n');
    let seen: { pr: unknown; files: unknown } | null = null;
    const afterPr: ActionFix = {
      kind: 'action',
      afterPr: true,
      describe: 'comment',
      run: async ({ pr, files }) => {
        seen = { pr, files };
        return 'commented';
      },
    };
    const withPr = await applyFixes(
      [
        finding({ fix: file('CODEOWNERS', 'a  @OWNER\n') }),
        finding({ fix: afterPr }),
      ],
      snapshot,
      run,
    );
    assert.deepEqual(withPr.findings[1].outcome, {
      status: 'fixed',
      detail: 'commented',
    });
    const passed = seen as { pr: { number: number }; files: unknown } | null;
    assert.equal(passed?.pr.number, 42);
    assert.deepEqual(passed.files, { CODEOWNERS: 'a  @OWNER\n' });

    const withoutPr = await applyFixes(
      [finding({ fix: afterPr })],
      await fakeSnapshot(),
      run,
    );
    assert.deepEqual(withoutPr.findings[0].outcome, {
      status: 'failed',
      detail: 'hygiene PR was not opened',
    });
  });

  it('logs the summary of every finding left with no fix', async () => {
    const log = fakeLog();
    const snapshot = await fakeSnapshot({ log });
    snapshot.workingCopy.attach('x', '1');
    await applyFixes(
      [
        finding({ summary: 'nothing to do here' }),
        finding({ fix: file('x', '1', 'wrote x') }),
      ],
      snapshot,
      run,
    );
    assert.deepEqual(log.calls.info, [
      'opened https://p/42',
      'nothing to do here',
    ]);
  });

  it('logs findings with no fix at their level, with URL and details', async () => {
    const log = fakeLog();
    const snapshot = await fakeSnapshot({ log });
    await applyFixes(
      [
        finding({
          level: 'error',
          summary: 'could not check',
          url: 'https://p/1',
          details: ['boom'],
        }),
        finding({ level: 'warning', summary: 'nobody', details: ['a', 'b'] }),
      ],
      snapshot,
      run,
    );
    assert.deepEqual(log.calls.error, ['could not check (https://p/1): boom']);
    assert.deepEqual(log.calls.warning, ['nobody: a, b']);
    assert.deepEqual(log.calls.info, []);
  });

  it('logs a failed action as an error where it fails', async () => {
    const log = fakeLog();
    const snapshot = await fakeSnapshot({ log });
    const action: ActionFix = {
      kind: 'action',
      describe: 'update',
      run: async () => {
        throw new Error('forbidden');
      },
    };
    await applyFixes(
      [
        finding({ summary: 'settings differ', fix: action }),
        finding({
          summary: 'conflicted',
          fix: file('x', '2'),
          outcome: { status: 'failed', detail: 'conflict' },
        }),
      ],
      snapshot,
      run,
    );
    // The already failed finding was logged by `runChecks`, not here.
    assert.deepEqual(log.calls.error, ['settings differ: forbidden']);
  });

  it('logs a failed action with its URL, and details before the reason', async () => {
    const log = fakeLog();
    const snapshot = await fakeSnapshot({ log });
    const failing: ActionFix = {
      kind: 'action',
      describe: 'act',
      run: async () => {
        throw new Error('forbidden');
      },
    };
    await applyFixes(
      [
        finding({
          summary: 'no reviewers',
          url: 'https://p/12',
          fix: failing,
        }),
        finding({
          summary: 'settings differ',
          details: ['disable the wiki', 'allow auto-merge'],
          fix: failing,
        }),
      ],
      snapshot,
      run,
    );
    assert.deepEqual(log.calls.error, [
      'no reviewers (https://p/12): forbidden',
      'settings differ: disable the wiki, allow auto-merge — forbidden',
    ]);
  });

  it('commits a leading-slash fix path without the slash and exposes it the same way', async () => {
    const snapshot = await fakeSnapshot();
    snapshot.workingCopy.attach('/x', '1');
    let seenFiles: unknown = null;
    const afterPr: ActionFix = {
      kind: 'action',
      afterPr: true,
      describe: 'comment',
      run: async ({ files }) => {
        seenFiles = files;
        return 'commented';
      },
    };
    const result = await applyFixes(
      [finding({ fix: file('/x', '1') }), finding({ fix: afterPr })],
      snapshot,
      run,
    );
    assert.deepEqual(
      listCallsTo(
        snapshot.octokit as never,
        'repos.createOrUpdateFileContents',
      )[0].path,
      'x',
    );
    assert.deepEqual(seenFiles, { x: '1' });
    assert.equal(result.findings[0].outcome?.status, 'fixed');
  });

  it('defers onlyWithOthers file fixes when nothing else needs a PR', async () => {
    const log = fakeLog();
    const snapshot = await fakeSnapshot({ log });
    const result = await applyFixes(
      [
        finding({
          summary: 'outdated',
          check: 'ci-workflow',
          fix: { ...file('x', '1'), onlyWithOthers: true },
        }),
      ],
      snapshot,
      run,
    );
    assert.deepEqual(result.findings[0].outcome, { status: 'deferred' });
    assert.deepEqual(log.calls.info, [
      'ci-workflow: outdated; will be applied once another fix opens a PR',
    ]);
    assert.equal(
      listCallsTo(snapshot.octokit as never, 'pulls.create').length,
      0,
    );
  });

  it('applies lone onlyWithOthers file fixes with applyAllFixes', async () => {
    const snapshot = await fakeSnapshot();
    snapshot.workingCopy.attach('x', '1');
    const result = await applyFixes(
      [finding({ fix: { ...file('x', '1'), onlyWithOthers: true } })],
      snapshot,
      { ...run, applyAllFixes: true },
    );
    assert.equal(result.findings[0].outcome?.status, 'fixed');
    assert.equal(
      listCallsTo(snapshot.octokit as never, 'pulls.create').length,
      1,
    );
  });

  it('applies onlyWithOthers file fixes alongside other file fixes', async () => {
    const snapshot = await fakeSnapshot();
    snapshot.workingCopy.attach('x', '1');
    snapshot.workingCopy.attach('y', '2');
    const result = await applyFixes(
      [
        finding({ fix: { ...file('x', '1'), onlyWithOthers: true } }),
        finding({ fix: file('y', '2') }),
      ],
      snapshot,
      run,
    );
    assert.deepEqual(
      result.findings.map((f) => f.outcome?.status),
      ['fixed', 'fixed'],
    );
  });

  it('leaves findings the runner already failed alone', async () => {
    const snapshot = await fakeSnapshot();
    const conflicted = finding({
      fix: file('x', '2'),
      outcome: { status: 'failed', detail: 'conflict' },
    });
    const result = await applyFixes([conflicted], snapshot, run);
    assert.deepEqual(result.findings[0].outcome, {
      status: 'failed',
      detail: 'conflict',
    });
    assert.equal(
      listCallsTo(snapshot.octokit as never, 'pulls.create').length,
      0,
    );
  });
});
