import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { AuditScreen } from "@/app/(panel)/_components/audit-screen";
import type { AuditEntry } from "@/lib/aegis-api";

vi.mock("next/navigation", () => ({
  usePathname: () => "/audit",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams("from=2026-12-01"),
}));

const entry = (id: number): AuditEntry => ({
  id,
  timestamp: "2026-12-20T10:00:00Z",
  actor: "root",
  action: "user.update",
  target_type: "user",
  target_id: "bob",
});

let fail: boolean;
let asked: string[];
beforeEach(() => {
  fail = true;
  asked = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string) => {
      asked.push(path);
      return fail
        ? Response.json({ detail: "no" }, { status: 500 })
        : Response.json({ entries: [entry(1)] });
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

// 200 rows take their time while other tests run beside it.
const SLOW = { timeout: 8_000 };

it("loads the rest of a range, and goes on by hand after a failure", async () => {
  const newest = Array.from({ length: 200 }, (_, i) => entry(400 - i));
  render(<AuditScreen initialOf="" initialAudit={newest} initialEvents={[]} />);
  fireEvent.click(await screen.findByRole("button", { name: "Load older" }));
  await waitFor(() => expect(asked).toHaveLength(2), SLOW);
  fail = false;
  await waitFor(() => {
    const again = screen.queryByRole("button", { name: "Load older" });
    if (again) fireEvent.click(again);
    expect(again).toBeNull();
  }, SLOW);
  expect(asked[0]).toContain("before=201");
  expect(screen.queryByText("Loading older entries…")).toBeNull();
}, 20_000);
