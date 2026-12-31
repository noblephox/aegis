"use client";

import { useState } from "react";
import { PlusIcon } from "lucide-react";

import {
  OptionList,
  OptionRow,
  useOptionList,
} from "@/components/kit/option-list";
import { Tag } from "@/components/kit/tag";
import { domainChoices, domainOf, whyNoChoice } from "@/lib/domain-choices";

const SHOWN = 6;

/**
 * A project's domains, ticked in a list. Like the kit's `MultiSelect`, which
 * can't offer what is being typed: "docs" here is docs.<each domain>.
 */
export function DomainPicker({
  id,
  labelledBy,
  describedBy,
  invalid,
  value,
  onChange,
  onAddDomain,
  domains,
  taken,
  project,
}: {
  id: string;
  labelledBy: string;
  describedBy?: string;
  invalid?: boolean;
  value: string[];
  onChange: (value: string[]) => void;
  /** `name`: the domain that what was typed would need. */
  onAddDomain: (name: string) => void;
  /** The domains that names can be under. */
  domains: string[];
  /** Names that are in use, and by whom. */
  taken: Map<string, string>;
  /** The project's name, to offer names from. */
  project: string;
}) {
  const list = useOptionList();
  // The list stays as it was opened: no tick moves or takes away a row.
  const [had, setHad] = useState(value);
  const [ticked, setTicked] = useState<string[]>([]);
  if (!list.open && had !== value) {
    setHad(value);
    setTicked([]);
  }

  const names = domainChoices({
    typed: list.query,
    domains,
    had,
    ticked,
    project,
  });
  const none = names.length === 0 ? whyNoChoice(list.query, domains) : null;
  const toggle = (name: string) => {
    if (!ticked.includes(name)) setTicked([...ticked, name]);
    onChange(
      value.includes(name)
        ? value.filter((x) => x !== name)
        : [...value, name].sort(),
    );
  };

  return (
    <OptionList
      list={list}
      field={null}
      id={id}
      labelledBy={labelledBy}
      describedBy={
        [value.length > 0 ? `${id}-value` : null, describedBy]
          .filter(Boolean)
          .join(" ") || undefined
      }
      invalid={invalid}
      active={value.length > 0}
      summary={value.join(", ")}
      triggerClassName="h-auto min-h-8 w-full pr-2 pl-1.5 max-sm:min-h-10 pointer-coarse:min-h-10"
      formWidth="w-(--anchor-width)"
      search
      noun="domains"
      searchPlaceholder="Type a name, like docs"
      multiselectable
      count={names.length + 1}
      empty={false}
      rows={
        <>
          {names.map((name) => {
            const by = value.includes(name) ? undefined : taken.get(name);
            return (
              <OptionRow
                key={name}
                mark="box"
                selected={value.includes(name)}
                disabled={by !== undefined}
                onSelect={() => toggle(name)}
                aria-label={by ? `${name}, used by ${by}` : name}
                // Long names wrap: a cut one can't be told from the next.
                label={
                  <span className="grid min-w-0 wrap-anywhere">
                    {name}
                    {by ? (
                      <span className="text-xs text-muted-foreground">
                        Used by {by}
                      </span>
                    ) : null}
                  </span>
                }
              />
            );
          })}
          {none ? (
            <li
              role="presentation"
              className="px-2 py-1.5 text-sm wrap-anywhere text-muted-foreground"
            >
              {none}
            </li>
          ) : null}
          <OptionRow
            mark="tick"
            reserveTick={false}
            selected={false}
            onSelect={() => {
              list.setOpen(false);
              onAddDomain(none ? domainOf(list.query) : "");
            }}
            aria-label="Add another domain"
            label={
              <span className="flex items-center gap-2 text-muted-foreground">
                <PlusIcon className="size-4" aria-hidden />
                Add another domain
              </span>
            }
          />
        </>
      }
    >
      {value.length === 0 ? (
        <span className="pl-1 text-muted-foreground">
          None: Caddy does not serve it
        </span>
      ) : (
        <span
          id={`${id}-value`}
          className="flex min-w-0 flex-1 flex-wrap items-center gap-1 py-1"
        >
          {value.slice(0, SHOWN).map((name) => (
            <Tag key={name} size="compact" className="max-w-full">
              <span className="truncate">{name}</span>
            </Tag>
          ))}
          {value.length > SHOWN ? (
            <Tag size="compact">{`+${value.length - SHOWN}`}</Tag>
          ) : null}
        </span>
      )}
    </OptionList>
  );
}
