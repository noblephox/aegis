/**
 * Turns the free-form details on log rows into fields a reader can scan:
 * audit entries carry a JSON object (`details_json`), daemon and auth events
 * a `key=value key2="value two"` string (`detail`). Pure functions, no React.
 */

import { fullStamp } from "@/lib/format";

export type DetailField = {
  key: string;
  value: string;
  /** Pretty-printed JSON or text with line breaks: show it as a block. */
  multiline: boolean;
};

/** A time as the daemon writes it. */
const STAMP = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/;

function fieldValue(value: unknown): { value: string; multiline: boolean } {
  if (value === null || value === undefined)
    return { value: "", multiline: false };
  if (typeof value === "string")
    return {
      value: STAMP.test(value) ? fullStamp(value) : value,
      multiline: value.includes("\n"),
    };
  if (typeof value === "boolean")
    return { value: value ? "yes" : "no", multiline: false };
  if (typeof value === "number")
    return { value: String(value), multiline: false };
  if (
    Array.isArray(value) &&
    value.every((v) => v === null || typeof v !== "object")
  )
    return { value: value.map((v) => String(v)).join(", "), multiline: false };
  // A changed field: {"from": "a", "to": "b"}.
  if (typeof value === "object" && "from" in value && "to" in value) {
    const [from, to] = [fieldValue(value.from), fieldValue(value.to)];
    if (!from.multiline && !to.multiline)
      return {
        value: `${from.value || "(empty)"} → ${to.value || "(empty)"}`,
        multiline: false,
      };
  }
  let text: string;
  try {
    text = JSON.stringify(value, null, 2);
  } catch {
    text = String(value);
  }
  return { value: text, multiline: text.includes("\n") };
}

/**
 * The fields of an audit entry's `details_json`. A JSON object gives one
 * field per key (in the order written); nested objects are pretty-printed
 * JSON, arrays of plain values are joined with ", ". Anything else (not
 * JSON, a bare value, an empty object) gives no fields.
 */
export function parseJsonDetails(
  raw: string | null | undefined,
): DetailField[] {
  if (!raw || !raw.trim()) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed))
    return [];
  return Object.entries(parsed as Record<string, unknown>).map(
    ([key, value]) => ({
      key: key.replaceAll("_", " "),
      ...fieldValue(value),
    }),
  );
}

/**
 * The fields of an event's `key=value` detail string. Values may be quoted
 * with `"` or `'` to hold spaces (`\"` escapes a quote inside); a key with
 * no `=` is skipped. Text that has no `key=value` pair at all gives no
 * fields, so the caller can fall back to the raw string.
 */
export function parseKeyValueDetails(
  raw: string | null | undefined,
): DetailField[] {
  if (!raw) return [];
  const fields: DetailField[] = [];
  const n = raw.length;
  let i = 0;
  while (i < n) {
    while (i < n && /\s/.test(raw[i])) i++;
    if (i >= n) break;
    const keyStart = i;
    while (i < n && raw[i] !== "=" && !/\s/.test(raw[i])) i++;
    const key = raw.slice(keyStart, i);
    if (i >= n || raw[i] !== "=" || !key) {
      // A bare word, not a pair: skip it.
      while (i < n && !/\s/.test(raw[i])) i++;
      continue;
    }
    i++; // past "="
    let value = "";
    const quote = raw[i];
    if (quote === '"' || quote === "'") {
      i++;
      while (i < n && raw[i] !== quote) {
        if (raw[i] === "\\" && i + 1 < n) {
          value += raw[i + 1];
          i += 2;
          continue;
        }
        value += raw[i];
        i++;
      }
      i++; // past the closing quote
    } else {
      const valueStart = i;
      while (i < n && !/\s/.test(raw[i])) i++;
      value = raw.slice(valueStart, i);
    }
    fields.push({
      key: key.replaceAll("_", " "),
      value,
      multiline: value.includes("\n"),
    });
  }
  return fields;
}

/**
 * One line for a table cell: the first `max` fields as `key: value`, joined
 * with " · ", "+N more" past that. Long values are cut. Empty when there
 * are no fields.
 */
export function summarizeFields(
  fields: DetailField[],
  max = 3,
  maxValue = 48,
): string {
  const shown = fields.slice(0, max).map(({ key, value }) => {
    const flat = value.replace(/\s+/g, " ").trim();
    const cut =
      flat.length > maxValue ? `${flat.slice(0, maxValue - 1)}…` : flat;
    return `${key}: ${cut || "—"}`;
  });
  const hidden = fields.length - shown.length;
  if (hidden > 0) shown.push(`+${hidden} more`);
  return shown.join(" · ");
}
