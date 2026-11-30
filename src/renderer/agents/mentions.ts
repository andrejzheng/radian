// `@` file mentions, following pi's editor (pi-tui autocomplete.js): the token before the caret
// starts with `@` (or `@"` for a path with spaces); picking a suggestion replaces that token.

/** Whitespace, quotes, `=` and CJK punctuation end a token, as in pi. */
const DELIMITER = /[\s"'=　-〿＀-￯]/u;
/** Opening wrappers that may precede a path in prose, e.g. `(@src`, unless the token closes them. */
const WRAPPERS: Record<string, string> = { "(": ")", "[": "]", "{": "}", "<": ">", "`": "`" };

export interface Mention {
  /** Where the token (its `@`) starts in the text. */
  start: number;
  query: string;
  quoted: boolean;
}

/** The `@` token that ends at the caret, given the text before the caret. */
export function mentionAt(before: string): Mention | undefined {
  const quoted = /(^|[\s　-〿＀-￯])@"([^"]*)$/u.exec(before);
  if (quoted) return { start: quoted.index + quoted[1].length, query: quoted[2], quoted: true };
  let start = before.length;
  while (start > 0 && !DELIMITER.test(before[start - 1])) start--;
  let token = before.slice(start);
  while (token && WRAPPERS[token[0]] && !token.includes(WRAPPERS[token[0]], 1)) {
    token = token.slice(1);
    start++;
  }
  return token.startsWith("@") ? { start, query: token.slice(1), quoted: false } : undefined;
}

/**
 * The text a suggestion puts in place of the token. A folder stays open (no space, no closing
 * quote) so suggestions continue inside it; a file ends the mention.
 */
export function mentionText(path: string, isDirectory: boolean, quoted: boolean): string {
  const needsQuotes = quoted || /[\s　-〿＀-￯]/u.test(path);
  if (isDirectory) return needsQuotes ? `@"${path}/` : `@${path}/`;
  return needsQuotes ? `@"${path}" ` : `@${path} `;
}
