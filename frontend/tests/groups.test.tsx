import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { GroupsScreen } from "@/app/(panel)/_components/groups-screen";
import type { AegisGroup } from "@/lib/aegis-api";

vi.mock("next/navigation", () => ({
  usePathname: () => "/groups",
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    refresh: vi.fn(),
    back: vi.fn(),
    prefetch: vi.fn(),
  }),
  useSearchParams: () => new URLSearchParams(),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const ops: AegisGroup = {
  name: "ops",
  description: "Operations",
  created_at: "2026-12-01T00:00:00Z",
  user_count: 1,
  project_count: 1,
  default_users: true,
  default_projects: false,
};

it("sends only the default that was changed: the other may be somebody else's by now", async () => {
  const sent: unknown[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_: unknown, init?: RequestInit) => {
      if (init?.method === "PUT") sent.push(JSON.parse(String(init.body)));
      return Response.json(
        init?.method === "PUT" ? { group: ops } : { groups: [ops] },
      );
    }),
  );
  render(<GroupsScreen initial={[ops]} operator={null} />);
  fireEvent.click(
    screen.getAllByRole("button", { name: "Actions for group ops" })[0],
  );
  fireEvent.click(await screen.findByRole("menuitem", { name: "Edit" }));
  fireEvent.click(
    await screen.findByRole("switch", { name: "Add to every new project" }),
  );
  fireEvent.click(screen.getByRole("button", { name: /^Save/ }));
  await waitFor(() => expect(sent).toEqual([{ default_projects: true }]));
});
