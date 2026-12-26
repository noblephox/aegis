const PAUSES = [200, 600, 1200, 2500];

/**
 * A change whose answer was lost. Caddy loads its config before the daemon
 * answers, and some browsers (WebKit on Linux) then drop the connection. So
 * look a few times whether it is there: `look` gives null while it is not.
 * `asked` is false when the server never answered.
 */
export async function lookAgain<T>(
  look: () => Promise<T | null>,
  pauses: readonly number[] = PAUSES,
): Promise<{ found: T | null; asked: boolean }> {
  let asked = false;
  for (const pause of pauses) {
    await new Promise((done) => setTimeout(done, pause));
    try {
      const found = await look();
      asked = true;
      if (found !== null) return { found, asked };
    } catch {
      // The next look may get through.
    }
  }
  return { found: null, asked };
}
