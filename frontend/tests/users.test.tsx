import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { UsersScreen } from "@/app/(panel)/_components/users-screen";
import type { AegisUser } from "@/lib/aegis-api";

let search = "";
vi.mock("next/navigation", () => ({
  usePathname: () => "/users",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(search),
}));

const user = (username: string, over: Partial<AegisUser> = {}): AegisUser =>
  ({
    id: username.length,
    username,
    enabled: true,
    note: "",
    groups: [],
    active_sessions: 0,
    mtls: null,
    token: null,
    sso: null,
    ...over,
  }) as AegisUser;
const users = [
  user("ann", { note: "On call", groups: ["ops"] }),
  user("bert", { note: "Bookkeeping", groups: ["finance"], enabled: false }),
  user("carla", { groups: ["dev"] }),
];

const show = (query = "") => {
  search = query;
  window.history.replaceState(null, "", `/users${query}`);
  render(
    <UsersScreen initial={users} availableGroups={[]} initialCAKeys={[]} />,
  );
};
const names = () =>
  ["ann", "bert", "carla"].filter(
    (name) => screen.queryAllByRole("link", { name: `Open ${name}` }).length,
  );

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({})),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the users page", () => {
  it("shows a note in a column of its own", () => {
    show();
    screen.getAllByText("Note");
    const cell = screen.getAllByText("On call")[0].closest("td")!;
    // Not under the name any more.
    expect(cell.textContent).toBe("On call");
  });

  it("says a missing username under its field", async () => {
    show();
    fireEvent.click(screen.getByRole("button", { name: "New user" }));
    const field = await screen.findByLabelText("Username");
    fireEvent.click(screen.getByRole("button", { name: "Create user" }));
    await screen.findByText(/username is missing/);
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(field);
  });

  it("a filter takes several values, any of them", () => {
    show("?group=ops,finance");
    expect(names()).toEqual(["ann", "bert"]);
    cleanup();
    show("?group=ops,finance&status=enabled");
    expect(names()).toEqual(["ann"]);
    cleanup();
    show("?status=enabled,disabled");
    expect(names()).toEqual(["ann", "bert", "carla"]);
  });

  it("an unknown value in a link is as if it was not there", () => {
    show("?status=gone");
    expect(names()).toEqual(["ann", "bert", "carla"]);
    cleanup();
    show("?status=disabled,gone");
    expect(names()).toEqual(["bert"]);
  });

  it("ticks a second status beside the first", () => {
    show("?status=disabled");
    fireEvent.click(screen.getByRole("button", { name: /^Status: Disabled/ }));
    fireEvent.click(screen.getByRole("option", { name: "Enabled" }));
    expect(names()).toEqual(["ann", "bert", "carla"]);
  });
});
