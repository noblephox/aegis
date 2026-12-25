/**
 * Text from a backend, made safe to read: React already escapes markup; this is about
 * characters that change how the text *reads*. Control characters, bidi overrides and
 * isolates, zero-width characters, LRM/RLM, line and paragraph separators, U+FEFF and
 * odd spaces are each shown as a visible `\xNN` (below U+0100) or `\uXXXX`: nobody can
 * hide, reorder or fake what the operator reads, and nothing is silently dropped.
 *
 * Escaped: every code point Python's `str.isprintable()` rejects, i.e. the Unicode
 * categories Cc, Cf, Cs, Co, Cn, Zl, Zp and Zs, except the ASCII space. Idempotent: its
 * output is printable.
 *
 * The kit runs backend error text through it where it shows it (errorReason in lib/api.ts);
 * a panel whose backend text may come from a third party cleans what it shows too.
 */
const UNSAFE = /[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Cn}\p{Zl}\p{Zp}\p{Zs}]/gu

function escape(c: string): string {
  const n = c.codePointAt(0) ?? 0
  return n < 0x100
    ? `\\x${n.toString(16).padStart(2, "0")}`
    : `\\u${n.toString(16).padStart(4, "0")}`
}

export function visibleText(value: unknown): string {
  const s = value === null || value === undefined ? "" : String(value)
  return s.replace(UNSAFE, (c) => (c === " " ? c : escape(c)))
}
