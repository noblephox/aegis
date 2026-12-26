import { describe, expect, it } from "vitest";

import type { AegisUser, CAKey } from "@/lib/aegis-api";
import {
  losersOnEmergency,
  losersOnFinish,
  nameLosers,
  onOldCA,
} from "@/lib/ca-rotation";

const user = (username: string, ca?: number) =>
  ({ username, mtls: ca ? { ca_id: ca } : null }) as AegisUser;
const keys = [
  { id: 2, role: "active" },
  { id: 1, role: "retiring" },
] as CAKey[];
const users = [
  user("carol", 1),
  user("bob", 2),
  user("alice", 1),
  user("dave"),
];

describe("who loses a certificate", () => {
  it("names the ones still on the old CA, the operator first", () => {
    const l = losersOnFinish(users, keys, "carol");
    expect(l).toEqual({ names: ["carol", "alice"], self: true });
    expect(nameLosers(l)).toBe("you (carol) and alice");
    expect(losersOnFinish(users, keys, "bob").self).toBe(false);
  });
  it("names everybody with a certificate in an emergency", () => {
    expect(losersOnEmergency(users, "bob").names).toEqual([
      "bob",
      "alice",
      "carol",
    ]);
  });
  it("cuts a long list and counts the rest", () => {
    const many = { names: ["a", "b", "c", "d"], self: false };
    expect(nameLosers(many, 2)).toBe("a, b and 2 more");
  });
});

it("knows an old certificate only while a rotation is open", () => {
  expect(users.filter((u) => onOldCA(u, keys)).map((u) => u.username)).toEqual([
    "carol",
    "alice",
  ]);
  expect(users.some((u) => onOldCA(u, keys.slice(0, 1)))).toBe(false);
});
