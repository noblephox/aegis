import { describe, expect, it } from "vitest";

import { scrollToShow } from "@/app/(panel)/_components/keep-in-view";

const view = { top: 50, bottom: 850 };

describe("scrollToShow", () => {
  it("stays when the whole card is in view", () => {
    expect(scrollToShow({ top: 100, bottom: 800 }, view, true)).toBe(0);
  });
  it("brings in the end that a new row pushed out", () => {
    expect(scrollToShow({ top: 400, bottom: 900 }, view, true)).toBe(62);
  });
  it("brings back a head that is out of view", () => {
    expect(scrollToShow({ top: 0, bottom: 400 }, view, false)).toBe(-62);
  });
  it("shows the end of a card that is higher than the view when it grew", () => {
    expect(scrollToShow({ top: 60, bottom: 1000 }, view, true)).toBe(162);
  });
  it("leaves such a card alone when a row went", () => {
    expect(scrollToShow({ top: 60, bottom: 1000 }, view, false)).toBe(0);
  });
});
