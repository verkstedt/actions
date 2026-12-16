import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { hasFailures, renderSlackText, report } from './report.ts';
import type { Finding } from './types.ts';

const fillOrder = [
  { key: 'failed', partial: true },
  { key: 'opened', partial: true },
  { key: 'preexisting', partial: false },
] as const;
const showOrder = ['failed', 'preexisting', 'opened'] as const;
const runUrl = 'https://example.test/run/1';

const prItems = (prefix: string, count: number) =>
  Array.from(
    { length: count },
    (_, i) =>
      `<https://gh.test/org/${prefix}-${i}/pull/1> — no reviewer assigned`,
  );

describe('renderSlackText', () => {
  it('lists every non-empty section in show order, then the footer', () => {
    const text = renderSlackText({
      sections: {
        failed: { heading: '*Failed:*', items: ['a — boom'] },
        opened: { heading: '*Opened:*', items: ['<u> — reviewer(s): @x'] },
        preexisting: { heading: '*Old:*', items: [] },
      },
      fillOrder,
      showOrder,
      runUrl,
    });
    assert.equal(
      text,
      [
        '',
        '*Failed:*',
        '1. a — boom',
        '',
        '*Opened:*',
        '1. <u> — reviewer(s): @x',
        '',
        `<${runUrl}|See full list with more details>`,
      ].join('\n'),
    );
  });

  it('stays within the Slack limit, truncating the less important lists', () => {
    const text = renderSlackText({
      sections: {
        failed: { heading: '*Failed:*', items: ['a — boom'] },
        opened: { heading: '*Opened:*', items: prItems('new', 200) },
        preexisting: { heading: '*Old:*', items: prItems('old', 50) },
      },
      fillOrder,
      showOrder,
      runUrl,
    });
    assert.ok(text.length <= 2600, `too long: ${text.length}`);
    assert.match(text, /1\. a — boom/);
    assert.match(text, /\*Opened:\*\n1\. </);
    assert.match(text, /… and \d+ more/);
    // Non-partial sections collapse to a count rather than list half.
    assert.match(text, /\*Old:\* 50 — see the run summary/);
    assert.doesNotMatch(text, /old-0/);
  });

  it('collapses a section to its count when even one item does not fit', () => {
    const text = renderSlackText({
      sections: {
        failed: { heading: '*Failed:*', items: [`x — ${'e'.repeat(2700)}`] },
        opened: { heading: '*Opened:*', items: [] },
        preexisting: { heading: '*Old:*', items: [] },
      },
      fillOrder,
      showOrder,
      runUrl,
    });
    assert.equal(
      text,
      [
        '',
        '*Failed:* 1 — see the run summary',
        '',
        `<${runUrl}|See full list with more details>`,
      ].join('\n'),
    );
  });
});

describe('report', () => {
  const options = {
    repoCount: 5,
    dryRun: false,
    previews: [],
    runUrl,
    serverUrl: 'https://gh.test',
  };
  const findings: Array<Finding> = [
    {
      repo: 'org/legacy',
      level: 'error',
      summary: 'could not list open PRs',
      details: ['Resource not accessible by integration'],
      outcome: { status: 'none' },
    },
    {
      repo: 'org/api',
      level: 'warning',
      summary: 'Dependabot PR has no reviewers and CODEOWNERS names nobody',
      url: 'https://p/pull/121',
      details: ['a', 'b', 'c', 'd', 'e', 'f', 'g'],
      outcome: { status: 'none' },
    },
    {
      repo: 'org/api',
      level: 'info',
      summary: 'Dependabot PR has no reviewers',
      url: 'https://p/pull/119',
      fix: {
        kind: 'action',
        describe: 'request @gone',
        run: async () => undefined,
      },
      outcome: { status: 'none', detail: 'none of @gone could be requested' },
    },
    {
      repo: 'org/shop',
      level: 'info',
      summary: 'dependabot config missing',
      fix: {
        kind: 'file',
        path: 'a',
        content: '',
        lang: '',
        describe: 'created a',
      },
      outcome: {
        status: 'fixed',
        url: 'https://p/pull/42',
        detail: 'reviewers: @alice, @org/web',
      },
    },
    {
      repo: 'org/shop',
      level: 'info',
      summary: 'CODEOWNERS lacks owners',
      fix: {
        kind: 'file',
        path: 'b',
        content: '',
        lang: '',
        describe: 'added b',
      },
      outcome: {
        status: 'fixed',
        url: 'https://p/pull/42',
        detail: 'reviewers: @alice, @org/web',
      },
    },
    {
      repo: 'org/shop',
      level: 'info',
      summary: 'CODEOWNERS uses a placeholder',
      fix: {
        kind: 'action',
        afterPr: true,
        describe: 'comment on the `@OWNER` lines',
        run: async () => undefined,
      },
      outcome: { status: 'fixed', detail: 'commented on the `@OWNER` lines' },
    },
    {
      repo: 'org/api',
      level: 'info',
      summary: 'Dependabot PR has no reviewers',
      url: 'https://p/pull/118',
      fix: {
        kind: 'action',
        describe: 'request @bob',
        run: async () => undefined,
      },
      outcome: { status: 'fixed', detail: 'requested @bob' },
    },
    {
      repo: 'org/docs',
      level: 'info',
      summary: 'hygiene PR already open',
      url: 'https://p/pull/7',
      outcome: {
        status: 'skipped',
        url: 'https://p/pull/7',
        detail: 'reviewer: @carol',
      },
    },
    {
      repo: 'org/quiet',
      level: 'info',
      summary: 'dependabot config is complete',
      outcome: { status: 'none' },
    },
    {
      repo: 'org/broken',
      level: 'info',
      summary: 'add x',
      fix: { kind: 'file', path: 'x', content: '', lang: '', describe: 'x' },
      outcome: { status: 'failed', detail: 'forbidden' },
    },
    {
      repo: 'org/later',
      level: 'info',
      summary: 'outdated CI template',
      fix: { kind: 'file', path: 'y', content: '', lang: '', describe: 'y' },
      outcome: { status: 'deferred' },
    },
  ];

  it('renders the job summary grouped by importance', () => {
    const { summary } = report(findings, options);
    assert.equal(
      summary,
      [
        '',
        '## Summary',
        '',
        '`repo-hygiene` run complete, 5 repo(s) checked.',
        '',
        '*💥 Failed:*',
        '1. [legacy](https://gh.test/org/legacy) — could not list open PRs — Resource not accessible by integration',
        '2. [broken](https://gh.test/org/broken) — add x — forbidden',
        '',
        '*⚠️ Needs attention:*',
        '1. [api#121](https://p/pull/121) — Dependabot PR has no reviewers and CODEOWNERS names nobody — a, b, c, d, e and 2 more',
        '2. [api#119](https://p/pull/119) — Dependabot PR has no reviewers — none of @gone could be requested',
        '',
        '*🆕 Opened PRs:*',
        '1. [shop#42](https://p/pull/42) — reviewers: @alice, @org/web',
        '',
        '*🔧 Fixed:*',
        '1. [api#118](https://p/pull/118) — Dependabot PR has no reviewers — requested @bob',
        '',
        '*🥶 Previously opened PRs:*',
        '1. [docs#7](https://p/pull/7) — reviewer: @carol',
        '',
        '*⏳ Will be applied once another fix opens a PR:*',
        '1. [later](https://gh.test/org/later) — outdated CI template',
        '',
      ].join('\n'),
    );
  });

  it('renders the same groups for Slack without details, and sets the outputs', () => {
    const { outputs } = report(findings, options);
    assert.equal(outputs.should_notify, 'true');
    assert.equal(outputs.slack_status, 'failure');
    assert.match(
      outputs.slack_text,
      /\*💥 Failed:\*\n1\. <https:\/\/gh\.test\/org\/legacy\|legacy> — could not list open PRs — Resource/,
    );
    assert.match(
      outputs.slack_text,
      /names nobody\n2\. <https:\/\/p\/pull\/119\|api#119> —/,
    );
    assert.doesNotMatch(outputs.slack_text, /names nobody — a, b/);
    assert.doesNotMatch(outputs.slack_text, /Will be applied|later/);
    assert.match(
      outputs.slack_text,
      /<https:\/\/example\.test\/run\/1\|See full list with more details>$/,
    );
    const json = JSON.parse(outputs.results_json);
    assert.equal(json.length, findings.length);
    assert.equal('fix' in json[3], false);
    assert.deepEqual(json[3].outcome, findings[3].outcome);
  });

  it('mentions mapped Slack users in the Slack text only', () => {
    const { outputs, summary } = report(findings, {
      ...options,
      slackUserIds: new Map([
        ['alice', 'U1'],
        ['carol', 'U3'],
      ]),
    });
    assert.match(outputs.slack_text, / — reviewers: <@U1>, @org\/web\n/);
    assert.match(outputs.slack_text, / — reviewer: <@U3>\n/);
    assert.match(outputs.slack_text, / — requested @bob\n/);
    assert.match(summary, / — reviewers: @alice, @org\/web\n/);
  });

  it('does not notify when only previously opened PRs and warnings remain', () => {
    const { outputs, summary } = report([findings[1], findings[7]], options);
    assert.equal(outputs.should_notify, 'false');
    assert.equal(outputs.slack_status, 'warning');
    assert.match(
      summary,
      /## Slack message\n\n<details>\n<summary>Not sent: nothing to notify about<\/summary>\n\n```\n/,
    );
  });

  it('switches the fix headings in a dry run and shows the previews and the Slack text', () => {
    const dry = findings.map((f) =>
      f.outcome?.status === 'fixed'
        ? {
            ...f,
            outcome: { status: 'would-fix' as const, detail: f.fix?.describe },
          }
        : f,
    );
    const { summary, outputs } = report(dry, {
      ...options,
      dryRun: true,
      previews: ['### `org/shop`: chore: Repo hygiene\n…\n'],
    });
    assert.match(
      summary,
      /\*🆕 Would open PRs \(dry run\):\*\n1\. \[shop\]\(https:\/\/gh\.test\/org\/shop\) — created a\n/,
    );
    assert.match(
      summary,
      /\*🔧 Would fix \(dry run\):\*\n1\. \[api#118\]\(https:\/\/p\/pull\/118\) — Dependabot PR has no reviewers — request @bob\n/,
    );
    assert.match(
      outputs.slack_text,
      /\*🔧 Would fix \(dry run\):\*\n1\. <https:\/\/p\/pull\/118\|api#118> — Dependabot PR has no reviewers — request @bob\n/,
    );
    assert.match(summary, /\n### `org\/shop`: chore: Repo hygiene\n…\n/);
    assert.match(
      summary,
      /## Slack message\n\n<details>\n<summary>Not sent: dry run<\/summary>/,
    );
    assert.match(outputs.slack_text, /Would open PRs \(dry run\)/);
  });

  it('lists actions run on the hygiene PR under Opened PRs, not Fixed', () => {
    const { summary } = report(
      [
        {
          repo: 'org/watch',
          level: 'info',
          summary: 'CODEOWNERS lacks owners',
          fix: {
            kind: 'file',
            path: 'c',
            content: '',
            lang: '',
            describe: 'c',
          },
          outcome: { status: 'fixed', url: 'https://p/pull/12' },
        },
        {
          repo: 'org/watch',
          level: 'info',
          summary: 'CODEOWNERS uses a placeholder',
          fix: {
            kind: 'action',
            afterPr: true,
            describe: 'comment',
            run: async () => undefined,
          },
          outcome: { status: 'fixed', detail: 'commented' },
        },
      ],
      options,
    );
    assert.match(
      summary,
      /\*🆕 Opened PRs:\*\n1\. \[watch#12\]\(https:\/\/p\/pull\/12\)\n/,
    );
    assert.doesNotMatch(summary, /Fixed/);
  });

  it('lists a hygiene PR without reviewers under Opened PRs and Needs attention', () => {
    const { summary } = report(
      [
        {
          repo: 'org/lonely',
          level: 'info',
          summary: 'dependabot config missing',
          fix: {
            kind: 'file',
            path: 'a',
            content: '',
            lang: '',
            describe: 'a',
          },
          outcome: {
            status: 'fixed',
            url: 'https://p/pull/5',
            detail: 'no reviewer assigned',
          },
        },
        {
          repo: 'org/lonely',
          level: 'warning',
          summary: 'new hygiene PR has no reviewer assigned',
          url: 'https://p/pull/5',
          outcome: { status: 'none' },
        },
      ],
      options,
    );
    assert.match(
      summary,
      /\*⚠️ Needs attention:\*\n1\. \[lonely#5\]\(https:\/\/p\/pull\/5\) — new hygiene PR has no reviewer assigned\n\n\*🆕 Opened PRs:\*\n1\. \[lonely#5\]\(https:\/\/p\/pull\/5\) — no reviewer assigned\n/,
    );
  });
});

describe('hasFailures', () => {
  const base: Finding = { repo: 'org/r', level: 'info', summary: 's' };

  it('is true for an error finding or a failed outcome', () => {
    assert.equal(hasFailures([{ ...base, level: 'error' }]), true);
    assert.equal(
      hasFailures([{ ...base, outcome: { status: 'failed' } }]),
      true,
    );
  });

  it('is false for warnings and other outcomes', () => {
    assert.equal(
      hasFailures([
        { ...base, level: 'warning' },
        { ...base, outcome: { status: 'fixed' } },
      ]),
      false,
    );
  });
});
