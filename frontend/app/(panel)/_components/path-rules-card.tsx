"use client";

import { useLayoutEffect, useRef } from "react";
import { PlusIcon, XIcon } from "lucide-react";

import { focusIfLost } from "@/app/(panel)/_components/focus-if-lost";
import { useKeepInView } from "@/app/(panel)/_components/keep-in-view";
import { MultiSelect } from "@/components/kit/multi-select";
import { Segmented } from "@/components/kit/segmented";
import { SortableList } from "@/components/kit/sortable-list";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Field, FieldDescription, FieldError } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import type { AegisGroup, PathRule } from "@/lib/aegis-api";
import { slideFrom } from "@/lib/motion";
import { coveredBy } from "@/lib/path-rules";
import { cn } from "@/lib/utils";

type Access = PathRule["access"];

/** A rule in the form; `key` tells the rows apart while paths are typed. */
export type DraftRule = PathRule & { key: string };

/** What the form's rows look like for rules as the server has them. */
export function draftRules(
  rules: readonly PathRule[],
  /** The rows on screen: one that shows the same path stays that row. */
  shown: readonly DraftRule[] = [],
): DraftRule[] {
  const keys = new Map(shown.map((r) => [r.path.trim(), r.key]));
  const taken = new Set(keys.values());
  return rules.map((rule) => {
    let key = keys.get(rule.path);
    if (key === undefined) {
      key = rule.path;
      // A row that had this path once may still go by it.
      while (taken.has(key)) key += "'";
      taken.add(key);
    }
    return { ...rule, key };
  });
}

/** For a row just added: one that no row has. The rows outlive this card (a
 *  project that is public for a moment, one just created), so it is read off them:
 *  two rows with one key would be changed and removed together. */
export function newRuleKey(rules: readonly DraftRule[]): string {
  let n = 1;
  while (rules.some((r) => r.key === `new-${n}`)) n += 1;
  return `new-${n}`;
}

const ADD_ID = "add-path";
const pathId = (key: string) => `rule-path-${key}`;

/** Who may open which path: rows in order, everything else in the last one. */
export function PathRulesCard({
  rules,
  onRules,
  rest,
  onRest,
  groups,
  onGroups,
  availableGroups,
  isPanel,
  problems,
  problem,
  allOfThem,
}: {
  rules: DraftRule[];
  onRules: (rules: DraftRule[]) => void;
  /** Who may open what no row names. */
  rest: Access;
  onRest: (rest: Access) => void;
  groups: string[];
  onGroups: (groups: string[]) => void;
  availableGroups: AegisGroup[];
  /** The panel's own project: its groups count for all of it. */
  isPanel: boolean;
  /** What is wrong with a row, by its place. */
  problems: ReadonlyMap<number, string>;
  /** What is wrong with all of it. */
  problem?: string;
  /** Saved by an older version: the last row asks for all its groups. */
  allOfThem: boolean;
}) {
  const options = availableGroups.map((g) => ({
    value: g.name,
    label: g.name,
  }));
  const set = (key: string, part: Partial<PathRule>) =>
    onRules(rules.map((r) => (r.key === key ? { ...r, ...part } : r)));

  const card = useRef<HTMLDivElement>(null);
  const keepInView = useKeepInView(card);

  // The first path changes the last row: it gets room for a cross and its text
  // moves in line with the field above. Both glide there.
  const crossRoom = useRef<HTMLSpanElement>(null);
  const lastPath = useRef<HTMLSpanElement>(null);
  const some = rules.length > 0;
  const hadSome = useRef(some);
  useLayoutEffect(() => {
    if (hadSome.current === some) return;
    hadSome.current = some;
    slideFrom(crossRoom.current, { marginLeft: some ? "-36px" : "20px" });
    slideFrom(lastPath.current, { paddingLeft: some ? "0px" : "10px" });
  }, [some]);

  function add() {
    const key = newRuleKey(rules);
    keepInView();
    onRules([
      ...rules,
      { key, path: "", access: isPanel ? "anyone" : "groups", groups: [] },
    ]);
    // The card scrolls itself into view: the browser would jump.
    requestAnimationFrame(() =>
      document.getElementById(pathId(key))?.focus({ preventScroll: true }),
    );
  }

  return (
    <Card ref={card}>
      <CardHeader>
        <CardTitle as="h2">Access by path</CardTitle>
        {isPanel ? (
          <CardDescription>
            Here a path can only be opened to anyone.
          </CardDescription>
        ) : (
          // Always a line here, or the card would jump with the first path.
          <CardDescription>
            {rules.length > 0
              ? "The first path that fits counts."
              : "Add a path to give it access of its own."}
          </CardDescription>
        )}
        <CardAction>
          <Button id={ADD_ID} variant="outline" onClick={add}>
            <PlusIcon aria-hidden />
            Add path
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent>
        <SortableList
          label="Paths, the first that fits counts"
          items={rules}
          itemKey={(r) => r.key}
          itemLabel={(r) => r.path.trim() || "the new path"}
          onReorder={onRules}
          last={
            <Field
              className="@container"
              data-invalid={Boolean(problem) || undefined}
            >
              <div className={ROW}>
                <span
                  ref={lastPath}
                  className={cn(
                    PATH,
                    LINE,
                    "text-sm",
                    rules.length && "px-2.5",
                  )}
                >
                  <span className="font-mono" translate="no">
                    *
                  </span>
                  <span className="ml-1.5 text-muted-foreground">
                    {rules.length > 0 ? "all others" : "all paths"}
                  </span>
                </span>
                <Who
                  of="all other paths"
                  id="proj-groups"
                  access={rest}
                  onAccess={onRest}
                  onlyGroups={isPanel}
                  groups={groups}
                  onGroups={onGroups}
                  options={options}
                />
                {/* Room for the cross the rows above have; it glides open with
                    the first of them, and -ml-3 takes back the row's gap. */}
                <span
                  aria-hidden
                  ref={crossRoom}
                  className={cn(
                    "h-8 shrink-0 @max-[40rem]:hidden",
                    rules.length > 0 ? cn(CROSS, "w-8") : "-ml-3 w-0",
                  )}
                />
              </div>
              {problem ? (
                <FieldError>{problem}</FieldError>
              ) : options.length === 0 ? (
                <FieldDescription>
                  No groups yet: create one under Groups first.
                </FieldDescription>
              ) : allOfThem && rest === "groups" ? (
                <FieldDescription>
                  Only users in all of these groups get in.
                </FieldDescription>
              ) : null}
            </Field>
          }
        >
          {(rule, i) => {
            const wrong = problems.get(i);
            const path = rule.path.trim();
            const above = path ? coveredBy(rules, i) : null;
            const errorId = `${pathId(rule.key)}-note`;
            return (
              <Field
                className="@container"
                data-invalid={Boolean(wrong) || undefined}
              >
                <div className={ROW}>
                  <div className={PATH}>
                    <Input
                      id={pathId(rule.key)}
                      aria-label="Path"
                      aria-invalid={Boolean(wrong) || undefined}
                      aria-describedby={wrong || above ? errorId : undefined}
                      className="font-mono"
                      placeholder="/api/*"
                      autoCapitalize="none"
                      autoComplete="off"
                      spellCheck={false}
                      value={rule.path}
                      onChange={(e) => set(rule.key, { path: e.target.value })}
                    />
                  </div>
                  <Who
                    of={path || "the new path"}
                    access={rule.access}
                    onAccess={(access) => set(rule.key, { access })}
                    onlyAnyone={isPanel}
                    groups={rule.groups}
                    onGroups={(next) => set(rule.key, { groups: next })}
                    options={options}
                  />
                  <div className={cn(LINE, CROSS)}>
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={`Remove ${path || "the new path"}`}
                      onClick={() => {
                        keepInView();
                        onRules(rules.filter((r) => r.key !== rule.key));
                        focusIfLost(ADD_ID);
                      }}
                    >
                      <XIcon aria-hidden />
                    </Button>
                  </div>
                </div>
                {wrong ? (
                  <FieldError id={errorId}>{wrong}</FieldError>
                ) : above ? (
                  <FieldDescription id={errorId}>
                    Never used: {above.path.trim()} above already takes it.
                  </FieldDescription>
                ) : null}
              </Field>
            );
          }}
        </SortableList>
      </CardContent>
    </Card>
  );
}

/** At the top: a field with many groups is higher than the rest of its row. */
const ROW = "flex min-w-0 flex-wrap items-start gap-x-3 gap-y-2";
const PATH = "w-1/3 shrink-0 @max-[40rem]:w-auto @max-[40rem]:flex-1";
/** As high as a field, for what stands beside one. */
const LINE =
  "flex min-h-8 items-center max-sm:min-h-10 pointer-coarse:min-h-10";

/** The cross has 8px on both sides, as the handle at the other end has. */
const CROSS = "-mr-2 -ml-1 shrink-0";

function Who({
  of,
  id,
  access,
  onAccess,
  onlyGroups = false,
  onlyAnyone = false,
  groups,
  onGroups,
  options,
}: {
  /** What it is for, for screen readers. */
  of: string;
  id?: string;
  access: Access;
  onAccess: (access: Access) => void;
  onlyGroups?: boolean;
  onlyAnyone?: boolean;
  groups: string[];
  onGroups: (groups: string[]) => void;
  options: { value: string; label: string }[];
}) {
  return (
    <div className="flex min-w-0 flex-1 flex-wrap items-start gap-x-3 gap-y-2 @max-[40rem]:order-last @max-[40rem]:basis-full">
      <Segmented<Access>
        label={`Who may open ${of}`}
        value={access}
        onChange={onAccess}
        options={[
          { value: "groups", label: "Groups", disabled: onlyAnyone },
          { value: "anyone", label: "Anyone", disabled: onlyGroups },
        ]}
      />
      {access === "groups" ? (
        <div className="min-w-48 flex-1">
          <MultiSelect
            id={id}
            aria-label={`Groups that may open ${of}`}
            noun="groups"
            placeholder="Nobody"
            options={options}
            value={groups}
            onChange={onGroups}
            disabled={options.length === 0}
            className="w-full"
          />
        </div>
      ) : (
        <span className={cn(LINE, "text-sm text-muted-foreground")}>
          No sign-in
        </span>
      )}
    </div>
  );
}
