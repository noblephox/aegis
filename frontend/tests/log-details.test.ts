import { describe, expect, it } from "vitest";

import {
  parseJsonDetails,
  parseKeyValueDetails,
  summarizeFields,
} from "@/lib/log-details";

describe("parseJsonDetails", () => {
  it("gives one field per key, in order", () => {
    expect(
      parseJsonDetails('{"name":"web","enabled":true,"port":8080}'),
    ).toEqual([
      { key: "name", value: "web", multiline: false },
      { key: "enabled", value: "true", multiline: false },
      { key: "port", value: "8080", multiline: false },
    ]);
  });

  it("joins plain arrays and pretty-prints nested values", () => {
    const fields = parseJsonDetails(
      '{"groups":["a","b"],"policy":{"mode":"any"},"x":null}',
    );
    expect(fields[0]).toEqual({
      key: "groups",
      value: "a, b",
      multiline: false,
    });
    expect(fields[1]).toEqual({
      key: "policy",
      value: '{\n  "mode": "any"\n}',
      multiline: true,
    });
    expect(fields[2]).toEqual({ key: "x", value: "", multiline: false });
  });

  it("gives nothing for empty, invalid or non-object JSON", () => {
    expect(parseJsonDetails(undefined)).toEqual([]);
    expect(parseJsonDetails("")).toEqual([]);
    expect(parseJsonDetails("not json")).toEqual([]);
    expect(parseJsonDetails("[1,2]")).toEqual([]);
    expect(parseJsonDetails('"text"')).toEqual([]);
    expect(parseJsonDetails("{}")).toEqual([]);
  });
});

describe("parseKeyValueDetails", () => {
  it("parses plain pairs", () => {
    expect(
      parseKeyValueDetails(
        "version=2.0.0-dev listen=127.0.0.1:18081 log_dir=/x/y",
      ),
    ).toEqual([
      { key: "version", value: "2.0.0-dev", multiline: false },
      { key: "listen", value: "127.0.0.1:18081", multiline: false },
      { key: "log_dir", value: "/x/y", multiline: false },
    ]);
  });

  it("handles quoted values, escapes, empty values and = inside values", () => {
    expect(
      parseKeyValueDetails(
        `reason="bad token here" note='it\\'s' empty= url=a=b`,
      ),
    ).toEqual([
      { key: "reason", value: "bad token here", multiline: false },
      { key: "note", value: "it's", multiline: false },
      { key: "empty", value: "", multiline: false },
      { key: "url", value: "a=b", multiline: false },
    ]);
  });

  it("skips bare words and gives nothing for free text", () => {
    expect(parseKeyValueDetails("started ok=yes")).toEqual([
      { key: "ok", value: "yes", multiline: false },
    ]);
    expect(parseKeyValueDetails("daemon started")).toEqual([]);
    expect(parseKeyValueDetails(undefined)).toEqual([]);
    expect(parseKeyValueDetails("=x")).toEqual([]);
  });
});

describe("summarizeFields", () => {
  it("shows the first fields and counts the rest", () => {
    const fields = parseKeyValueDetails("a=1 b=2 c=3 d=4 e=5");
    expect(summarizeFields(fields)).toBe("a: 1 · b: 2 · c: 3 · +2 more");
    expect(summarizeFields(fields, 5)).toBe("a: 1 · b: 2 · c: 3 · d: 4 · e: 5");
  });

  it("flattens and cuts long values", () => {
    const [field] = parseJsonDetails('{"p":{"k":"v"}}');
    expect(summarizeFields([field])).toBe('p: { "k": "v" }');
    expect(
      summarizeFields(
        [{ key: "k", value: "x".repeat(60), multiline: false }],
        3,
        10,
      ),
    ).toBe(`k: ${"x".repeat(9)}…`);
    expect(summarizeFields([])).toBe("");
  });
});

describe("changed fields", () => {
  it("read as before and after", () => {
    const [enabled, note, groups] = parseJsonDetails(
      '{"enabled":{"from":true,"to":false},"note":{"from":"","to":"x"},"groups":{"from":["a","b"],"to":null}}',
    );
    expect(enabled.value).toBe("true → false");
    expect(note.value).toBe("(empty) → x");
    expect(groups.value).toBe("a, b → (empty)");
  });
});
