/** Slack user IDs keyed by lower-cased GitHub login. */
export type SlackUserIds = ReadonlyMap<string, string>;

/** A GitHub login: alphanumerics and inner hyphens. */
const LOGIN_RE = /[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?/;

/** A GitHub login, then whitespace, then a Slack user ID. */
const LINE_RE = new RegExp(
  String.raw`^(?<login>${LOGIN_RE.source})\s+(?<id>[UW][A-Z0-9]+)$`,
);

/**
 * Parse a GitHub login → Slack user ID mapping, one per line: the login,
 * any amount of whitespace, the ID. `#` starts a comment, on its own
 * line or at the end of one; blank lines are skipped. Lines that do not
 * parse are returned in `invalidLines`, so a typo costs one mention
 * rather than the whole run.
 */
export function parseSlackUserIds(text: string): {
  ids: SlackUserIds;
  invalidLines: Array<string>;
} {
  const ids = new Map<string, string>();
  const invalidLines: Array<string> = [];
  for (const rawLine of text.split('\n')) {
    const line = rawLine.split('#', 1)[0].trim();
    if (line === '') {
      continue;
    }
    const { login, id } = LINE_RE.exec(line)?.groups ?? {};
    if (login && id) {
      ids.set(login.toLowerCase(), id);
    } else {
      invalidLines.push(rawLine.trim());
    }
  }
  return { ids, invalidLines };
}

const CODE_BLOCK_RE = /```[\s\S]*?```/;
const INLINE_CODE_RE = /`[^`\n]*`/;
/**
 * `@login` of a user, capturing the login — not an `@org/team` one, nor
 * the `@` of an e-mail address, whose local part may end in `.+-`.
 */
const USER_HANDLE_RE = new RegExp(
  String.raw`(?<![\w.+-])@(${LOGIN_RE.source})(?![\w/-])`,
);

const HANDLE_OR_CODE_RE = new RegExp(
  [CODE_BLOCK_RE, INLINE_CODE_RE, USER_HANDLE_RE]
    .map((re) => re.source)
    .join('|'),
  'g',
);

/**
 * Replace `@login` handles with Slack mentions of the users in `ids`,
 * outside of code, where Slack would show the mention’s markup.
 */
export function mapGitHubMentionsToSlack(
  text: string,
  ids?: SlackUserIds,
): string {
  if (!ids) {
    return text;
  }
  return text.replace(HANDLE_OR_CODE_RE, (match, login?: string) => {
    const id = login && ids.get(login.toLowerCase());
    return id ? `<@${id}>` : match;
  });
}
