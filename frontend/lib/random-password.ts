const SETS = [
  "abcdefghijkmnopqrstuvwxyz",
  "ABCDEFGHJKLMNPQRSTUVWXYZ",
  "23456789",
  "!@#$%^&*-_=+?",
];

/** Even over `max`: values from the uneven end are drawn again. */
function randomIndex(max: number): number {
  const buf = new Uint32Array(1);
  const limit = Math.floor(0xffffffff / max) * max;
  do crypto.getRandomValues(buf);
  while (buf[0] >= limit);
  return buf[0] % max;
}

const pick = (from: string) => from[randomIndex(from.length)];

/** Random, with at least one character of each kind, none easily misread. */
export function randomPassword(length = 32): string {
  const chars = SETS.map(pick);
  while (chars.length < length) chars.push(pick(SETS.join("")));
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomIndex(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join("");
}
