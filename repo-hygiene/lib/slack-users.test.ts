import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { mapGitHubMentionsToSlack, parseSlackUserIds } from './slack-users.ts';

describe('parseSlackUserIds', () => {
  it('reads login and ID separated by any whitespace, skipping comments', () => {
    const { ids, invalidLines } = parseSlackUserIds(
      [
        '# Header comment',
        '',
        'alice U012ABC',
        'Bob\t \tW0XYZ  # Bob Builder',
        '   # indented comment',
        'carol-dev    U999  ',
      ].join('\n'),
    );
    assert.deepEqual(
      [...ids],
      [
        ['alice', 'U012ABC'],
        ['bob', 'W0XYZ'],
        ['carol-dev', 'U999'],
      ],
    );
    assert.deepEqual(invalidLines, []);
  });

  it('reports lines that do not parse', () => {
    const { ids, invalidLines } = parseSlackUserIds(
      ['alice', 'bob U1 extra', 'carol not-an-id', 'dave U1'].join('\n'),
    );
    assert.deepEqual([...ids], [['dave', 'U1']]);
    assert.deepEqual(invalidLines, [
      'alice',
      'bob U1 extra',
      'carol not-an-id',
    ]);
  });

  it('accepts CRLF line endings', () => {
    const { ids } = parseSlackUserIds('alice U1\r\nbob U2\r\n');
    assert.deepEqual(
      [...ids],
      [
        ['alice', 'U1'],
        ['bob', 'U2'],
      ],
    );
  });
});

describe('mapGitHubMentionsToSlack', () => {
  const ids = new Map([
    ['alice', 'U1'],
    ['bob', 'U2'],
  ]);

  it('replaces known handles, case-insensitively', () => {
    assert.equal(
      mapGitHubMentionsToSlack('reviewers: @Alice, @bob, @carol', ids),
      'reviewers: <@U1>, <@U2>, @carol',
    );
  });

  it('leaves teams, inline code and e-mail addresses alone', () => {
    assert.equal(
      mapGitHubMentionsToSlack(
        '@alice/web `@alice` alice@bob.test @alice',
        ids,
      ),
      '@alice/web `@alice` alice@bob.test <@U1>',
    );
  });

  it('leaves e-mail addresses whose local part ends in punctuation alone', () => {
    assert.equal(
      mapGitHubMentionsToSlack(
        'build-@bob.test a.@bob.test a+@bob.test (@bob), @alice.',
        ids,
      ),
      'build-@bob.test a.@bob.test a+@bob.test (<@U2>), <@U1>.',
    );
  });

  it('leaves handles anywhere inside inline code and code blocks alone', () => {
    assert.equal(
      mapGitHubMentionsToSlack(
        '`cc @alice` @bob ```\nping @alice\n``` @alice',
        ids,
      ),
      '`cc @alice` <@U2> ```\nping @alice\n``` <@U1>',
    );
  });

  it('does not match a known login as a prefix of a longer handle', () => {
    assert.equal(
      mapGitHubMentionsToSlack('@alice-x @bobby', ids),
      '@alice-x @bobby',
    );
  });
});
