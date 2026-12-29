import { describe, expect, it } from "vitest";

import {
  CA_WARN_DAYS,
  credentialLabel,
  daysLeft,
  expiryPhrase,
  expiryState,
  expiryTone,
  isExpired,
  needsRenewal,
  shortLeft,
} from "@/lib/expiry";

const NOW = "2026-12-20T12:00:00Z";
const inDays = (d: number) =>
  new Date(Date.parse(NOW) + d * 24 * 60 * 60 * 1000).toISOString();

describe("daysLeft", () => {
  it("counts whole days, rounding down", () => {
    expect(daysLeft(inDays(12), NOW)).toBe(12);
    expect(daysLeft(inDays(12.9), NOW)).toBe(12);
    expect(daysLeft(inDays(0.5), NOW)).toBe(0);
    expect(daysLeft(inDays(-0.5), NOW)).toBe(-1);
    expect(daysLeft(inDays(-3), NOW)).toBe(-3);
  });

  it("is null with no or an invalid date", () => {
    expect(daysLeft(null, NOW)).toBeNull();
    expect(daysLeft(undefined, NOW)).toBeNull();
    expect(daysLeft("", NOW)).toBeNull();
    expect(daysLeft("not a date", NOW)).toBeNull();
  });

  it("accepts a millisecond now", () => {
    expect(daysLeft(inDays(5), Date.parse(NOW))).toBe(5);
  });
});

describe("expiryState", () => {
  it("is never without a date", () => {
    expect(expiryState(null, NOW)).toBe("never");
  });

  it("warns within 14 days by default", () => {
    expect(expiryState(inDays(30), NOW)).toBe("ok");
    expect(expiryState(inDays(14), NOW)).toBe("ok");
    expect(expiryState(inDays(13.9), NOW)).toBe("soon");
    expect(expiryState(inDays(0.01), NOW)).toBe("soon");
  });

  it("is expired once the instant has passed", () => {
    expect(isExpired(NOW, NOW)).toBe(true);
    expect(expiryState(inDays(-0.01), NOW)).toBe("expired");
    expect(expiryState(inDays(-40), NOW)).toBe("expired");
  });

  it("takes a custom threshold (the CA's 60 days)", () => {
    expect(expiryState(inDays(45), NOW, CA_WARN_DAYS)).toBe("soon");
    expect(expiryState(inDays(90), NOW, CA_WARN_DAYS)).toBe("ok");
  });
});

describe("tone and renewal", () => {
  it("maps states to tones", () => {
    expect(expiryTone("never")).toBe("ok");
    expect(expiryTone("ok")).toBe("ok");
    expect(expiryTone("soon")).toBe("warn");
    expect(expiryTone("expired")).toBe("danger");
  });

  it("flags soon and expired only", () => {
    expect(needsRenewal("soon")).toBe(true);
    expect(needsRenewal("expired")).toBe(true);
    expect(needsRenewal("ok")).toBe(false);
    expect(needsRenewal("never")).toBe(false);
  });
});

describe("labels", () => {
  it("credentialLabel never calls an expired credential active", () => {
    expect(credentialLabel(null, NOW)).toBe("Active");
    expect(credentialLabel(inDays(90), NOW)).toBe("Active");
    expect(credentialLabel(inDays(4), NOW)).toBe("4 days left");
    expect(credentialLabel(inDays(1), NOW)).toBe("1 day left");
    expect(credentialLabel(inDays(0.5), NOW)).toBe("Under a day left");
    expect(credentialLabel(inDays(-0.01), NOW)).toBe("Expired");
  });

  it("shortLeft", () => {
    expect(shortLeft(null, NOW)).toBe("never");
    expect(shortLeft(inDays(-1), NOW)).toBe("expired");
    expect(shortLeft(inDays(0.5), NOW)).toBe("<1d");
    expect(shortLeft(inDays(12), NOW)).toBe("12d");
    expect(shortLeft(inDays(150), NOW)).toBe("5mo");
    expect(shortLeft(inDays(800), NOW)).toBe("2y");
  });

  it("expiryPhrase", () => {
    expect(expiryPhrase(null, NOW)).toBe("never expires");
    expect(expiryPhrase(inDays(0.5), NOW)).toBe("expires within a day");
    expect(expiryPhrase(inDays(1), NOW)).toBe("expires in 1 day");
    expect(expiryPhrase(inDays(12), NOW)).toBe("expires in 12 days");
    expect(expiryPhrase(inDays(-0.5), NOW)).toBe("expired less than a day ago");
    expect(expiryPhrase(inDays(-1), NOW)).toBe("expired 1 day ago");
    expect(expiryPhrase(inDays(-3.5), NOW)).toBe("expired 3 days ago");
  });
});
