import { expect, it } from "vitest";

import { addressProblem, recordTypes } from "@/lib/addresses";

it("knows an address of its family", () => {
  expect(addressProblem("ipv4", "203.0.113.10")).toBeNull();
  for (const typed of ["", "203.0.113", "203.0.113.256", "2001:db8::10"])
    expect(addressProblem("ipv4", typed)).toMatch(/like 203/);
  expect(addressProblem("ipv6", "2001:db8::10")).toBeNull();
  for (const typed of ["", "203.0.113.10", "2001:db8:::1", "fe80::1%eth0"])
    expect(addressProblem("ipv6", typed)).toMatch(/like 2001/);
});

it("names the records to make", () => {
  expect(recordTypes([])).toBe("A");
  expect(recordTypes(["203.0.113.10", "2001:db8::10"])).toBe("A and AAAA");
});
