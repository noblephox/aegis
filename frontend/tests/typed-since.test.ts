import { expect, it } from "vitest";

import { keepTyped, typedSince } from "@/lib/typed-since";

it("keeps what was typed after a save was sent, and follows the server else", () => {
  const sent = { name: "a", note: "", groups: ["ops", "dev"] };
  expect(
    keepTyped(
      sent,
      { name: "a", note: "later ", groups: ["dev", "ops"] },
      { name: "A", note: "", groups: ["ops"] },
    ),
  ).toEqual({ name: "A", note: "later ", groups: ["ops"] });
  expect(typedSince({ name: "a", note: "later" }, sent)).toEqual({
    note: "later",
  });
});
