/**
 * How wide a line of text is, without a DOM: the same answer on the server
 * and in the browser, so a table's columns have their final widths in the
 * first paint (components/kit/table-columns.ts).
 *
 * Character widths of Inter in hundredths of an em (digits are the tabular
 * ones, the widest they get), measured at 14px. The mono font is 0.6em a
 * character. A theme with another sans font is close enough: the numbers are
 * only ever used with a little room to spare.
 */
const REGULAR: Record<number, string> = {
  24: "ijl",
  27: " \u00a0\u202f,.:;I!`'",
  33: "\\ft|·",
  39: "/()[]r{}",
  50: '_"^?',
  55: "skxz",
  57: "avyJLce",
  60: "FhnuEo",
  63: "bdgpq#Z$&PRS",
  65: "*+-0123456789<=>BT~K",
  70: "XYAVDC",
  77: "HUGNOQ",
  88: "wmM",
  100: "@%W",
}

const WIDTHS = new Map<string, number>()
for (const [width, chars] of Object.entries(REGULAR))
  for (const char of chars) WIDTHS.set(char, Number(width) / 100)

/** Anything not in the table: lowercase letters of other alphabets, then capitals, then wide scripts. */
function otherWidth(char: string): number {
  const code = char.codePointAt(0) ?? 0
  if (code > 0x2e7f) return 1.04
  return char === char.toLowerCase() ? 0.62 : 0.74
}

export type TextLook = {
  /** Font size in px. */
  size: number
  mono?: boolean
  medium?: boolean
}

/** The width of one line of text in px, rounded up by at most a few px. */
export function textWidth(text: string, look: TextLook): number {
  let em = 0
  if (look.mono) em = [...text].length * 0.6
  else {
    for (const char of text) em += WIDTHS.get(char) ?? otherWidth(char)
    if (look.medium) em *= 1.015
  }
  return em * look.size
}
