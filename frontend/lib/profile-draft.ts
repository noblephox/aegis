/**
 * What an operator types into a user's profile, against what the server has.
 * Pure, so a save sends only what was changed and news from somebody else
 * never overwrites what was typed.
 */
export type Profile = { groups: readonly string[]; note: string };

const sameGroups = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((g) => b.includes(g));
const sameNote = (a: string, b: string) => a.trim() === b.trim();

/** The changed fields only, as the API takes them. */
export function changedProfile(
  saved: Profile,
  draft: Profile,
): { groups?: string[]; note?: string } {
  return {
    ...(sameGroups(saved.groups, draft.groups)
      ? {}
      : { groups: [...draft.groups] }),
    ...(sameNote(saved.note, draft.note) ? {} : { note: draft.note.trim() }),
  };
}

/** The server has `fresh` now: fields nobody typed in follow it, others stay. */
export function rebaseProfile(
  saved: Profile,
  draft: Profile,
  fresh: Profile,
): Profile {
  const mine = changedProfile(saved, draft);
  return {
    groups:
      mine.groups && !sameGroups(draft.groups, fresh.groups)
        ? draft.groups
        : fresh.groups,
    note:
      mine.note !== undefined && !sameNote(draft.note, fresh.note)
        ? draft.note
        : fresh.note,
  };
}

/** What somebody else changed between `saved` and `fresh`, one line each. */
export function profileNews(saved: Profile, fresh: Profile): string[] {
  const lines: string[] = [];
  if (!sameGroups(saved.groups, fresh.groups)) {
    lines.push(
      fresh.groups.length
        ? `Groups are now ${fresh.groups.join(", ")}.`
        : "There are no groups now.",
    );
  }
  if (!sameNote(saved.note, fresh.note)) {
    lines.push(
      fresh.note.trim()
        ? `The note is now "${fresh.note.trim()}".`
        : "The note is empty now.",
    );
  }
  return lines;
}
