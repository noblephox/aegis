/** What the daemon takes as a username or a group name, once in lower case. */
const IDENTIFIER = /^[a-z0-9][a-z0-9._-]{0,62}$/;

/** What is wrong with a new name, in plain words, or null. */
export function nameProblem(raw: string, what = "The name"): string | null {
  const name = raw.trim().toLowerCase();
  if (!name) return `${what} is missing.`;
  if (IDENTIFIER.test(name)) return null;
  if (name.length > 63) return `${what} is too long. Use up to 63 characters.`;
  if (/^[._-]/.test(name))
    return `${what} has to start with a letter or a digit.`;
  return `${what} may only have the letters a to z, digits, dots, hyphens and underscores.`;
}
