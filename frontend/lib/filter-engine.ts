/**
 * Headless structured query filter engine for `QueryFilters`
 * (`components/kit/query-filters.tsx`).
 *
 * Pure TypeScript (no DOM or React dependency):
 * - Typed field schema (`text`, `select`, `multiselect`, `number`, `date`, `boolean`)
 * - Complete operator matrix with semantic inverse pairs (`negatesTo`)
 * - Value coercion across operator switches (`multi -> single`, `range -> single`, `* -> none`)
 * - One filter-and-count pass (`filterRows`): the rows left, and each option's
 *   self-excluding count. `facet` (lib/facets.ts, FilterBar lists) is built on it.
 * - URI-safe compact URL codec immune to commas/delimiters in option values
 */

import { parseDay } from "@/components/kit/date-field-days"

export type FilterFieldKind =
  | "text"
  | "select"
  | "multiselect"
  | "number"
  | "date"
  | "boolean"

export type OperatorArity = "none" | "single" | "multi" | "range"

export type FilterOperatorId =
  | "is"
  | "is_not"
  | "any_of"
  | "none_of"
  | "contains"
  | "not_contains"
  | "starts_with"
  | "ends_with"
  | "eq"
  | "neq"
  | "gt"
  | "gte"
  | "lt"
  | "lte"
  | "between"
  | "not_between"
  | "before"
  | "after"
  | "empty"
  | "not_empty"

export type FilterOperatorDef = {
  readonly id: FilterOperatorId
  readonly label: string
  readonly arity: OperatorArity
  readonly negatesTo?: FilterOperatorId
}

export type FilterOption = {
  readonly value: string
  readonly label: string
  /** Optional semantic color token dot (e.g. `bg-chart-ok`, `bg-chart-warn`, `bg-chart-danger`). */
  readonly dotClass?: string
  /** Optional static or server-provided hit count; overridden when live facet counts are computed. */
  readonly count?: number
  /** Draw a divider above this option in option lists. */
  readonly separator?: boolean
}

export type FilterFieldSchema<Row = Record<string, unknown>> = {
  readonly id: string
  readonly label: string
  readonly kind: FilterFieldKind
  readonly placeholder?: string
  readonly unit?: string
  /** Render option rows and active chip values in monospace (`font-mono text-xs leading-5`, `translate="no"`). */
  readonly mono?: boolean
  /** Restrict date pickers to past (`<= today`), future (`>= today`), or any. */
  readonly dateDirection?: "past" | "future" | "any"
  readonly options?: readonly FilterOption[]
  readonly operators?: readonly FilterOperatorId[]
  readonly defaultOperator?: FilterOperatorId
  /** Extracts the comparable cell value from a row for client-side filtering / facet counting. */
  readonly getValue?: (row: Row) => unknown
}

export type FilterRule = {
  readonly id: string
  readonly field: string
  /** `null` marks a newly created rule awaiting operator selection (`data-incomplete="true"`). */
  readonly operator: FilterOperatorId | null
  readonly values: readonly string[]
}

export const FILTER_OPERATORS: Record<FilterOperatorId, FilterOperatorDef> = {
  is: { id: "is", label: "is", arity: "single", negatesTo: "is_not" },
  is_not: { id: "is_not", label: "is not", arity: "single", negatesTo: "is" },
  any_of: {
    id: "any_of",
    label: "is any of",
    arity: "multi",
    negatesTo: "none_of",
  },
  none_of: {
    id: "none_of",
    label: "is none of",
    arity: "multi",
    negatesTo: "any_of",
  },
  contains: {
    id: "contains",
    label: "contains",
    arity: "single",
    negatesTo: "not_contains",
  },
  not_contains: {
    id: "not_contains",
    label: "does not contain",
    arity: "single",
    negatesTo: "contains",
  },
  starts_with: { id: "starts_with", label: "starts with", arity: "single" },
  ends_with: { id: "ends_with", label: "ends with", arity: "single" },
  eq: { id: "eq", label: "equals", arity: "single", negatesTo: "neq" },
  neq: {
    id: "neq",
    label: "does not equal",
    arity: "single",
    negatesTo: "eq",
  },
  gt: { id: "gt", label: "is greater than", arity: "single", negatesTo: "lte" },
  gte: { id: "gte", label: "at least", arity: "single", negatesTo: "lt" },
  lt: { id: "lt", label: "is less than", arity: "single", negatesTo: "gte" },
  lte: { id: "lte", label: "at most", arity: "single", negatesTo: "gt" },
  between: {
    id: "between",
    label: "is between",
    arity: "range",
    negatesTo: "not_between",
  },
  not_between: {
    id: "not_between",
    label: "is not between",
    arity: "range",
    negatesTo: "between",
  },
  before: { id: "before", label: "is before", arity: "single" },
  after: { id: "after", label: "is after", arity: "single" },
  empty: {
    id: "empty",
    label: "is empty",
    arity: "none",
    negatesTo: "not_empty",
  },
  not_empty: {
    id: "not_empty",
    label: "is not empty",
    arity: "none",
    negatesTo: "empty",
  },
}

export const DEFAULT_OPERATORS_BY_KIND: Record<
  FilterFieldKind,
  readonly FilterOperatorId[]
> = {
  select: ["is", "is_not", "any_of", "none_of", "empty", "not_empty"],
  multiselect: ["any_of", "none_of", "is", "is_not", "empty", "not_empty"],
  text: [
    "contains",
    "not_contains",
    "starts_with",
    "ends_with",
    "is",
    "is_not",
    "empty",
    "not_empty",
  ],
  number: [
    "eq",
    "neq",
    "gt",
    "gte",
    "lt",
    "lte",
    "between",
    "not_between",
    "empty",
    "not_empty",
  ],
  date: [
    "is",
    "is_not",
    "before",
    "after",
    "between",
    "not_between",
    "empty",
    "not_empty",
  ],
  boolean: ["is", "is_not"],
}

export function getOperator(
  id: FilterOperatorId | string | null | undefined
): FilterOperatorDef | undefined {
  if (!id) return undefined
  return Object.hasOwn(FILTER_OPERATORS, id)
    ? FILTER_OPERATORS[id as FilterOperatorId]
    : undefined
}

export function operatorsForField<Row>(
  field: FilterFieldSchema<Row>
): readonly FilterOperatorDef[] {
  const ids = field.operators ?? DEFAULT_OPERATORS_BY_KIND[field.kind]
  return ids.map((id) => FILTER_OPERATORS[id])
}

/** Preserves compatible values when switching operators on an existing rule. */
export function coerceValues(
  prevValues: readonly string[],
  nextArity: OperatorArity
): string[] {
  if (nextArity === "none") return []
  if (nextArity === "single") {
    const first = prevValues.find((v) => v.trim() !== "")
    return first !== undefined ? [first] : []
  }
  if (nextArity === "range") {
    return prevValues.slice(0, 2)
  }
  return [...new Set(prevValues.filter((v) => v.trim() !== ""))]
}

/** Flips a rule's operator to its semantic inverse while keeping all values intact.
 *  When `field` is given, returns `null` if the inverse operator is not allowed by the field. */
export function negateRule<Row = Record<string, unknown>>(
  rule: FilterRule,
  field?: FilterFieldSchema<Row>
): FilterRule | null {
  const op = getOperator(rule.operator)
  if (!op?.negatesTo) return null
  if (field) {
    const allowed = field.operators ?? DEFAULT_OPERATORS_BY_KIND[field.kind]
    if (!allowed.includes(op.negatesTo)) return null
  }
  return { ...rule, operator: op.negatesTo }
}

/** Whether a rule has enough information to actively filter rows. */
export function isRuleActive(rule: FilterRule): boolean {
  const op = getOperator(rule.operator)
  if (!op) return false
  if (op.arity === "none") return true
  if (op.arity === "range") {
    return Boolean(rule.values[0]?.trim() && rule.values[1]?.trim())
  }
  return rule.values.some((v) => v.trim() !== "")
}

function isEmptyValue(raw: unknown): boolean {
  if (raw === null || raw === undefined) return true
  if (typeof raw === "string") return raw.trim() === ""
  if (Array.isArray(raw)) return raw.length === 0
  return false
}

function toStringList(raw: unknown): string[] {
  if (raw === null || raw === undefined) return []
  if (Array.isArray(raw)) return raw.map((item) => String(item))
  return [String(raw)]
}

function toBooleanString(raw: unknown): "true" | "false" | null {
  if (raw === null || raw === undefined) return null
  if (typeof raw === "boolean") return raw ? "true" : "false"
  if (typeof raw === "string") {
    const normalized = raw.trim().toLowerCase()
    if (normalized === "") return null
    if (normalized === "true") return "true"
    if (normalized === "false") return "false"
  }
  return Boolean(raw) ? "true" : "false"
}

function isFiniteNumberToken(v: string | undefined): boolean {
  return typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))
}

/** Evaluates a single active rule against one extracted row value. */
export function matchesFilterRule(
  rule: FilterRule,
  rawValue: unknown,
  kind: FilterFieldKind
): boolean {
  if (!isRuleActive(rule)) return true
  const op = rule.operator
  if (!op) return true

  if (op === "empty") return isEmptyValue(rawValue)
  if (op === "not_empty") return !isEmptyValue(rawValue)

  if (kind === "number") {
    const num = typeof rawValue === "number" ? rawValue : Number(rawValue)
    if (Number.isNaN(num) || isEmptyValue(rawValue)) return false
    const a = Number(rule.values[0])
    if (Number.isNaN(a)) return true
    if (op === "eq") return num === a
    if (op === "neq") return num !== a
    if (op === "gt") return num > a
    if (op === "gte") return num >= a
    if (op === "lt") return num < a
    if (op === "lte") return num <= a
    if (op === "between" || op === "not_between") {
      const b = Number(rule.values[1])
      if (Number.isNaN(b)) return true
      const [lo, hi] = a <= b ? [a, b] : [b, a]
      const inside = num >= lo && num <= hi
      return op === "between" ? inside : !inside
    }
    return true
  }

  if (kind === "date") {
    if (isEmptyValue(rawValue)) return false
    const day = String(rawValue).slice(0, 10)
    const rawA = rule.values[0]
    const a = rawA && parseDay(rawA) ? rawA.slice(0, 10) : ""
    if (!a) return true
    if (op === "is") return day === a
    if (op === "is_not") return day !== a
    if (op === "before") return day < a
    if (op === "after") return day > a
    if (op === "between" || op === "not_between") {
      const rawB = rule.values[1]
      const b = rawB && parseDay(rawB) ? rawB.slice(0, 10) : ""
      if (!b) return true
      const [lo, hi] = a <= b ? [a, b] : [b, a]
      const inside = day >= lo && day <= hi
      return op === "between" ? inside : !inside
    }
    return true
  }

  if (kind === "boolean") {
    const boolStr = toBooleanString(rawValue)
    if (boolStr === null) return false
    const target = rule.values[0] ?? "true"
    return op === "is_not" ? boolStr !== target : boolStr === target
  }

  if (kind === "select" || kind === "multiselect") {
    const items = toStringList(rawValue)
    const wanted = new Set(rule.values)
    if (op === "is") return items.some((v) => v === rule.values[0])
    if (op === "is_not") return !items.some((v) => v === rule.values[0])
    if (op === "any_of") return items.some((v) => wanted.has(v))
    if (op === "none_of") return !items.some((v) => wanted.has(v))
    return true
  }

  // kind === "text"
  const text = isEmptyValue(rawValue) ? "" : String(rawValue).toLowerCase()
  const needle = (rule.values[0] ?? "").toLowerCase()
  if (op === "contains") return text.includes(needle)
  if (op === "not_contains") return !text.includes(needle)
  if (op === "starts_with") return text.startsWith(needle)
  if (op === "ends_with") return text.endsWith(needle)
  if (op === "is") return text === needle
  if (op === "is_not") return text !== needle
  return true
}

function readFieldValue<Row>(
  row: Row,
  field: FilterFieldSchema<Row>
): unknown {
  if (field.getValue) return field.getValue(row)
  return (row as Record<string, unknown>)[field.id]
}

/** Field kinds whose values are options, and so have counts. */
const COUNTED_KINDS: ReadonlySet<FilterFieldKind> = new Set([
  "select",
  "multiselect",
  "boolean",
])

/**
 * The one filter-and-count pass (used by `QueryFilters`, the mock backend and
 * `facet` in lib/facets.ts). Rules on different fields narrow together (AND);
 * an `any_of` rule's picks widen (OR).
 *
 * `ruleCounts[ruleId][value]`: how many rows would be left with that value,
 * under every OTHER active rule (including sibling rules on the same field),
 * so editing a chip never zeroes its own options while still reflecting
 * sibling rules on the same field.
 * `matchedCounts[field][value]`: counts over rows matching ALL active rules
 * (used for new/incomplete chips).
 * `counts[field][value]`: `ruleCounts` when a field has a single active rule,
 * otherwise `matchedCounts`. Counted fields default to option kinds
 * (`select`, `multiselect`, `boolean`).
 */
type CompiledRule<Row> = {
  rule: FilterRule
  field: FilterFieldSchema<Row>
  match: (rawValue: unknown) => boolean
}

function compileRuleMatcher(
  rule: FilterRule,
  kind: FilterFieldKind
): (rawValue: unknown) => boolean {
  const op = rule.operator
  if (!op) return () => true
  if (op === "empty") return isEmptyValue
  if (op === "not_empty") return (raw) => !isEmptyValue(raw)

  if (kind === "number") {
    const a = Number(rule.values[0])
    if (Number.isNaN(a)) {
      return (raw) => {
        const n = typeof raw === "number" ? raw : Number(raw)
        return !Number.isNaN(n) && !isEmptyValue(raw)
      }
    }
    if (op === "between" || op === "not_between") {
      const b = Number(rule.values[1])
      if (Number.isNaN(b)) {
        return (raw) => {
          const n = typeof raw === "number" ? raw : Number(raw)
          return !Number.isNaN(n) && !isEmptyValue(raw)
        }
      }
      const lo = a <= b ? a : b
      const hi = a <= b ? b : a
      const negate = op === "not_between"
      return (raw) => {
        const n = typeof raw === "number" ? raw : Number(raw)
        if (Number.isNaN(n) || isEmptyValue(raw)) return false
        const inside = n >= lo && n <= hi
        return negate ? !inside : inside
      }
    }
    return (raw) => {
      const n = typeof raw === "number" ? raw : Number(raw)
      if (Number.isNaN(n) || isEmptyValue(raw)) return false
      if (op === "eq") return n === a
      if (op === "neq") return n !== a
      if (op === "gt") return n > a
      if (op === "gte") return n >= a
      if (op === "lt") return n < a
      if (op === "lte") return n <= a
      return true
    }
  }

  if (kind === "date") {
    const rawA = rule.values[0]
    const a = rawA && parseDay(rawA) ? rawA.slice(0, 10) : ""
    if (!a) return (raw) => !isEmptyValue(raw)
    if (op === "between" || op === "not_between") {
      const rawB = rule.values[1]
      const b = rawB && parseDay(rawB) ? rawB.slice(0, 10) : ""
      if (!b) return (raw) => !isEmptyValue(raw)
      const lo = a <= b ? a : b
      const hi = a <= b ? b : a
      const negate = op === "not_between"
      return (raw) => {
        if (isEmptyValue(raw)) return false
        const day = String(raw).slice(0, 10)
        const inside = day >= lo && day <= hi
        return negate ? !inside : inside
      }
    }
    return (raw) => {
      if (isEmptyValue(raw)) return false
      const day = String(raw).slice(0, 10)
      if (op === "is") return day === a
      if (op === "is_not") return day !== a
      if (op === "before") return day < a
      if (op === "after") return day > a
      return true
    }
  }

  if (kind === "boolean") {
    const target = rule.values[0] ?? "true"
    const negate = op === "is_not"
    return (raw) => {
      const boolStr = toBooleanString(raw)
      if (boolStr === null) return false
      return negate ? boolStr !== target : boolStr === target
    }
  }

  if (kind === "select" || kind === "multiselect") {
    if (op === "is" || op === "is_not") {
      const target = rule.values[0]
      const negate = op === "is_not"
      return (raw) => {
        if (raw === null || raw === undefined) return negate
        if (Array.isArray(raw)) {
          let hit = false
          for (let i = 0; i < raw.length; i++) {
            if (String(raw[i]) === target) {
              hit = true
              break
            }
          }
          return negate ? !hit : hit
        }
        const hit = String(raw) === target
        return negate ? !hit : hit
      }
    }
    if (op === "any_of" || op === "none_of") {
      const wanted = new Set(rule.values)
      const negate = op === "none_of"
      return (raw) => {
        if (raw === null || raw === undefined) return negate
        if (Array.isArray(raw)) {
          let hit = false
          for (let i = 0; i < raw.length; i++) {
            if (wanted.has(String(raw[i]))) {
              hit = true
              break
            }
          }
          return negate ? !hit : hit
        }
        const hit = wanted.has(String(raw))
        return negate ? !hit : hit
      }
    }
    return () => true
  }

  // kind === "text"
  const needle = (rule.values[0] ?? "").toLowerCase()
  return (raw) => {
    const text = isEmptyValue(raw) ? "" : String(raw).toLowerCase()
    if (op === "contains") return text.includes(needle)
    if (op === "not_contains") return !text.includes(needle)
    if (op === "starts_with") return text.startsWith(needle)
    if (op === "ends_with") return text.endsWith(needle)
    if (op === "is") return text === needle
    if (op === "is_not") return text !== needle
    return true
  }
}

function incrementFacetCount(
  count: Record<string, number>,
  raw: unknown
): void {
  if (raw === null || raw === undefined) return
  if (typeof raw === "string") {
    count[raw] = (count[raw] ?? 0) + 1
    return
  }
  if (!Array.isArray(raw)) {
    const key = String(raw)
    count[key] = (count[key] ?? 0) + 1
    return
  }
  const len = raw.length
  if (len === 0) return
  if (len === 1) {
    const key = String(raw[0])
    count[key] = (count[key] ?? 0) + 1
    return
  }
  const seen = new Set<string>()
  for (let i = 0; i < len; i++) {
    const key = String(raw[i])
    if (!seen.has(key)) {
      seen.add(key)
      count[key] = (count[key] ?? 0) + 1
    }
  }
}

export function filterRows<Row>(
  rows: readonly Row[],
  rules: readonly FilterRule[],
  fields: readonly FilterFieldSchema<Row>[],
  counted: readonly FilterFieldSchema<Row>[] = fields.filter((f) =>
    COUNTED_KINDS.has(f.kind)
  )
): {
  rows: Row[]
  counts: Record<string, Record<string, number>>
  ruleCounts: Record<string, Record<string, number>>
  matchedCounts: Record<string, Record<string, number>>
} {
  const fieldMap = new Map(fields.map((f) => [f.id, f]))
  const countedSet = new Set(counted.map((f) => f.id))
  const active: CompiledRule<Row>[] = []
  for (const rule of rules) {
    const field = fieldMap.get(rule.field)
    if (field && isRuleActive(rule)) {
      active.push({ rule, field, match: compileRuleMatcher(rule, field.kind) })
    }
  }
  const matchedCounts: Record<string, Record<string, number>> =
    Object.fromEntries(counted.map((f) => [f.id, {}]))
  const ruleCounts: Record<string, Record<string, number>> = Object.fromEntries(
    active
      .filter(({ field }) => countedSet.has(field.id))
      .map(({ rule }) => [rule.id, {}])
  )
  const left: Row[] = []
  for (const row of rows) {
    // The single active rule that turns the row away, or "*" for two or more.
    let failed: CompiledRule<Row> | "*" | null = null
    for (let i = 0; i < active.length; i++) {
      const entry = active[i]
      if (entry.match(readFieldValue(row, entry.field))) continue
      if (failed !== null) {
        failed = "*"
        break
      }
      failed = entry
    }
    if (failed === "*") continue
    if (failed === null) {
      left.push(row)
      for (let i = 0; i < counted.length; i++) {
        const field = counted[i]
        incrementFacetCount(matchedCounts[field.id], readFieldValue(row, field))
      }
      for (let i = 0; i < active.length; i++) {
        const { rule, field } = active[i]
        const count = ruleCounts[rule.id]
        if (count) incrementFacetCount(count, readFieldValue(row, field))
      }
    } else {
      const count = ruleCounts[failed.rule.id]
      if (count) {
        incrementFacetCount(count, readFieldValue(row, failed.field))
      }
    }
  }
  const activeByField = new Map<string, string[]>()
  for (const { rule, field } of active) {
    if (!countedSet.has(field.id)) continue
    const ids = activeByField.get(field.id)
    if (ids) ids.push(rule.id)
    else activeByField.set(field.id, [rule.id])
  }
  const counts: Record<string, Record<string, number>> = {}
  for (const field of counted) {
    const ids = activeByField.get(field.id)
    counts[field.id] =
      ids && ids.length === 1 ? ruleCounts[ids[0]] : matchedCounts[field.id]
  }
  return { rows: left, counts, ruleCounts, matchedCounts }
}

/** Compiles active rules into a reusable predicate for client-side tables. */
export function compileClientFilter<Row>(
  rules: readonly FilterRule[],
  fields: readonly FilterFieldSchema<Row>[]
): (row: Row) => boolean {
  const fieldMap = new Map(fields.map((f) => [f.id, f]))
  const compiled: CompiledRule<Row>[] = []
  for (const rule of rules) {
    const field = fieldMap.get(rule.field)
    if (field && isRuleActive(rule)) {
      compiled.push({
        rule,
        field,
        match: compileRuleMatcher(rule, field.kind),
      })
    }
  }
  if (compiled.length === 0) return () => true
  return (row) => {
    for (let i = 0; i < compiled.length; i++) {
      const entry = compiled[i]
      if (!entry.match(readFieldValue(row, entry.field))) return false
    }
    return true
  }
}

/** Evaluates all active rules against a row (logical AND across rules). */
export function matchesFilterRules<Row>(
  rules: readonly FilterRule[],
  row: Row,
  fields: readonly FilterFieldSchema<Row>[]
): boolean {
  return compileClientFilter(rules, fields)(row)
}

/** `filterRows`' counts for one field (or for one rule, excluding only that rule). */
export function computeFieldFacetCounts<Row>(
  rows: readonly Row[],
  rules: readonly FilterRule[],
  targetField: FilterFieldSchema<Row>,
  fields: readonly FilterFieldSchema<Row>[],
  excludeRuleId?: string
): Record<string, number> {
  const res = filterRows(rows, rules, fields, [targetField])
  if (excludeRuleId) {
    return res.ruleCounts[excludeRuleId] ?? res.matchedCounts[targetField.id]
  }
  return res.counts[targetField.id]
}

/**
 * Serializes active filter rules into one compact, URI-safe query param value
 * (`field:op:enc1|enc2;field2:op:enc`). Immune to commas or colons in values.
 */
export function serializeFilterRules(rules: readonly FilterRule[]): string {
  return rules
    .filter(isRuleActive)
    .map((rule) => {
      const f = encodeURIComponent(rule.field)
      const o = encodeURIComponent(rule.operator ?? "")
      const vals = rule.values.map((v) => encodeURIComponent(v)).join("|")
      return vals ? `${f}:${o}:${vals}` : `${f}:${o}`
    })
    .join(";")
}

/** Parses rules produced by `serializeFilterRules`, ignoring malformed entries. */
export function parseFilterRules<Row = Record<string, unknown>>(
  raw: string | null | undefined,
  fields?: readonly FilterFieldSchema<Row>[]
): FilterRule[] {
  if (!raw || !raw.trim()) return []
  const fieldById = fields ? new Map(fields.map((f) => [f.id, f])) : null
  const out: FilterRule[] = []
  let seq = 0

  for (const segment of raw.split(";")) {
    if (!segment) continue
    const parts = segment.split(":")
    if (parts.length < 2) continue
    let field: string
    let opRaw: string
    try {
      field = decodeURIComponent(parts[0])
      opRaw = decodeURIComponent(parts[1])
    } catch {
      continue
    }
    const schema = fieldById?.get(field)
    if (fieldById && !schema) continue
    const op = getOperator(opRaw)
    if (!op) continue
    if (schema) {
      const allowedOps =
        schema.operators ?? DEFAULT_OPERATORS_BY_KIND[schema.kind]
      if (!allowedOps.includes(op.id)) continue
    }

    let values: string[] = []
    if (parts.length >= 3 && parts[2] !== "") {
      try {
        values = parts
          .slice(2)
          .join(":")
          .split("|")
          .map((v) => decodeURIComponent(v))
      } catch {
        continue
      }
    }
    const coerced = coerceValues(values, op.arity)
    if (schema?.kind === "date" && op.arity !== "none") {
      if (op.arity === "range") {
        if (!parseDay(coerced[0]) || !parseDay(coerced[1])) continue
      } else if (!parseDay(coerced[0])) {
        continue
      }
    }
    if (schema?.kind === "number" && op.arity !== "none") {
      if (op.arity === "range") {
        if (!isFiniteNumberToken(coerced[0]) || !isFiniteNumberToken(coerced[1]))
          continue
      } else if (op.arity === "multi") {
        if (coerced.length === 0 || !coerced.every(isFiniteNumberToken))
          continue
      } else if (!isFiniteNumberToken(coerced[0])) {
        continue
      }
    }
    const rule: FilterRule = {
      id: `rule-${++seq}`,
      field,
      operator: op.id,
      values: coerced,
    }
    if (isRuleActive(rule)) out.push(rule)
  }
  return out
}
