import { expect, it, vi } from "vitest";

import { lookAgain } from "@/lib/lost-answer";

it("looks until it is there, and tells silence from no", async () => {
  const look = vi
    .fn<() => Promise<string | null>>()
    .mockRejectedValueOnce(new Error("no connection"))
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce("wiki");
  expect(await lookAgain(look, [0, 0, 0, 0])).toEqual({
    found: "wiki",
    asked: true,
  });
  expect(look).toHaveBeenCalledTimes(3);
  expect(await lookAgain(async () => null, [0])).toEqual({
    found: null,
    asked: true,
  });
  expect(await lookAgain(() => Promise.reject(new Error("x")), [0])).toEqual({
    found: null,
    asked: false,
  });
});
