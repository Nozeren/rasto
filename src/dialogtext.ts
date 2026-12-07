/**
 * Text from outside (a window title, a caller's search text) shown in Rasto's confirmation dialog: one plain line, no
 * control or invisible formatting characters, no line breaks, capped, so it can't add sentences of its own.
 */
export function dialogText(text: string, max = 80): string {
  const line = text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ').replace(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

/** A caller's window text Rasto won't even look up: control or formatting characters, or very long. */
export function suspiciousWindowText(text: string): boolean {
  return text.length > 200 || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(text);
}
