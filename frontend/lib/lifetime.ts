/** A session lifetime as the CLI writes it: "90m", "12h", "7d". */

const UNITS = { d: 86_400, h: 3_600, m: 60, s: 1 } as const;

export function formatLifetime(seconds: number): string {
  for (const [unit, size] of Object.entries(UNITS)) {
    if (seconds >= size && seconds % size === 0)
      return `${seconds / size}${unit}`;
  }
  return `${seconds}s`;
}

/** Seconds, or null when it is not a lifetime between 5 minutes and 90 days. */
export function parseLifetime(text: string): number | null {
  const match = /^(\d+)\s*([dhms])$/i.exec(text.trim());
  if (!match) return null;
  const seconds =
    Number(match[1]) * UNITS[match[2].toLowerCase() as keyof typeof UNITS];
  return seconds >= 300 && seconds <= 90 * UNITS.d ? seconds : null;
}
