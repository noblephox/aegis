import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { UserDetailScreen } from "@/app/(panel)/_components/user-detail-screen";
import type { AegisProject, AegisUser, CAKey } from "@/lib/aegis-api";
import type { OperatorContext } from "@/lib/lockout";

const router = {
  push: vi.fn(),
  replace: vi.fn(),
  refresh: vi.fn(),
  back: vi.fn(),
  prefetch: vi.fn(),
};
vi.mock("next/navigation", () => ({
  usePathname: () => "/users/bob",
  useRouter: () => router,
  useSearchParams: () => new URLSearchParams(),
}));

const bob: AegisUser = {
  id: 2,
  username: "bob",
  enabled: true,
  groups: ["dev", "ops"],
  note: "",
  version: 3,
  token: { user_id: 2, prefix: "aeg_1", issued_at: "2026-12-01T00:00:00Z" },
  mtls: {
    user_id: 2,
    ca_id: 1,
    serial: "abc",
    fingerprint: "f",
    not_before: "2025-01-01T00:00:00Z",
    not_after: "2025-02-01T00:00:00Z",
    issued_at: "2025-01-01T00:00:00Z",
  },
  active_sessions: 0,
  created_at: "2026-12-01T00:00:00Z",
  updated_at: "2026-12-01T00:00:00Z",
};

type Answer = { status?: number; body: unknown };
let calls: { method: string; path: string; body: unknown }[] = [];
let answers: Record<string, Answer> = {};

beforeEach(() => {
  calls = [];
  answers = { "GET /api/users/bob": { body: { user: bob, sessions: [] } } };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      calls.push({
        method,
        path: url,
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      const { status = 200, body } = answers[`${method} ${url}`] ?? {
        status: 500,
        body: {},
      };
      return new Response(JSON.stringify(body), { status });
    }),
  );
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: vi.fn().mockResolvedValue(undefined) },
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const caKeys = [{ id: 1, role: "active" }] as CAKey[];
const rotating = [
  { id: 2, role: "active" },
  { id: 1, role: "retiring" },
] as CAKey[];

const show = (
  operator: OperatorContext | null = null,
  keys = caKeys,
  user = bob,
  projects: AegisProject[] = [],
) =>
  render(
    <UserDetailScreen
      initialUser={user}
      initialSessions={[]}
      availableGroups={[]}
      projects={projects}
      caKeys={keys}
      operator={operator}
    />,
  );

const asBob: OperatorContext = {
  username: "bob",
  groups: ["ops"],
  method: "token",
  panelGroups: ["ops"],
};

const press = (name: string | RegExp) =>
  fireEvent.click(screen.getByRole("button", { name }));

describe("saving a profile", () => {
  it("sends only the note when only the note was changed", async () => {
    answers["PUT /api/users/bob"] = {
      body: { user: { ...bob, note: "on call", groups: ["dev"] } },
    };
    show();
    fireEvent.change(screen.getByLabelText(/^Note/), {
      target: { value: "on call" },
    });
    press("Save profile");
    await waitFor(() =>
      expect(calls.find((c) => c.method === "PUT")?.body).toEqual({
        note: "on call",
        version: 3,
      }),
    );
  });

  it("keeps the typed text after a 409 and shows what is different", async () => {
    answers["PUT /api/users/bob"] = { status: 409, body: { detail: "stale" } };
    answers["GET /api/users/bob"] = {
      body: {
        user: { ...bob, version: 4, note: "theirs", groups: ["dev"] },
        sessions: [],
      },
    };
    show();
    const note = screen.getByLabelText<HTMLInputElement>(/^Note/);
    fireEvent.change(note, { target: { value: "mine" } });
    press("Save profile");
    expect(await screen.findByText(/Groups are now dev\./)).toBeVisible();
    expect(screen.getByText('The note is now "theirs".')).toBeVisible();
    expect(note.value).toBe("mine");
  });

  it("never shows a bare status", async () => {
    answers["PUT /api/users/bob"] = { status: 502, body: null };
    show();
    fireEvent.change(screen.getByLabelText(/^Note/), {
      target: { value: "x" },
    });
    press("Save profile");
    expect(await screen.findByText(/does not answer/)).toBeVisible();
    expect(screen.queryByText(/502/)).toBeNull();
  });
});

it("calls an expired certificate expired", () => {
  show();
  expect(screen.getAllByText("Expired").length).toBeGreaterThan(0);
});

describe("a secret that is shown once", () => {
  const issue = async () => {
    answers["POST /api/users/bob/token/rotate"] = {
      body: { user: bob, token: "aeg_secret", prefix: "aeg_2" },
    };
    press("Rotate API token");
    fireEvent.click(
      (await screen.findAllByRole("button", { name: "Rotate token" })).at(-1)!,
    );
  };

  it("stays on Escape until it was copied", async () => {
    show();
    await issue();
    await screen.findByText("API token ready");
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(await screen.findByText(/^Not copied yet/)).toBeVisible();

    press("Copy API token");
    fireEvent.click(await screen.findByRole("button", { name: "Done" }));
    await waitFor(() =>
      expect(screen.queryByText("API token ready")).toBeNull(),
    );
  });

  it("goes when the person says so", async () => {
    show();
    await issue();
    fireEvent.click(
      await screen.findByRole("button", { name: "Close without copying" }),
    );
    await waitFor(() =>
      expect(screen.queryByText("API token ready")).toBeNull(),
    );
  });

  it("asks for the name first when it is the operator's own way in", async () => {
    show(asBob);
    await issue();
    expect(
      await screen.findByText("This locks you out of the panel"),
    ).toBeVisible();
    expect(calls.some((c) => c.method === "POST")).toBe(false);
  });
});

it("says whose certificate is of the old Root CA, only during a rotation", () => {
  show();
  expect(screen.queryByText(/old Root CA/)).toBeNull();
  cleanup();
  show(null, rotating);
  screen.getByText(/Of the old Root CA/);
});

it("renews a token for as long as the one before", async () => {
  answers["POST /api/users/bob/token/rotate"] = {
    body: { user: bob, token: "aeg_x_y", prefix: "aeg_x" },
  };
  show(null, caKeys, {
    ...bob,
    token: {
      user_id: bob.id,
      prefix: "aeg_1",
      issued_at: "2026-12-01T10:00:00Z",
      expires_at: "2026-12-06T10:00:00Z",
    },
  });
  press("Rotate API token");
  const days = await screen.findByLabelText<HTMLInputElement>("Expires after");
  expect(days.value).toBe("5");
  const all = screen.getAllByRole("button", { name: "Rotate token" });
  fireEvent.click(all[all.length - 1]);
  await waitFor(() =>
    expect(calls.find((c) => c.method === "POST")?.body).toEqual({
      expires_days: 5,
    }),
  );
});

it("pages through what a user can open, and finds one", async () => {
  const projects = Array.from(
    { length: 13 },
    (_, i) =>
      ({
        id: i + 1,
        name: `app-${i + 1}`,
        domains: [`app-${i + 1}.example.com`],
        enabled: true,
        auth_mode: "protected",
        token_enabled: true,
        groups: i === 12 ? [] : ["dev"],
        rest_access: "groups",
        rules:
          i === 12
            ? [{ path: "/api/*", access: "groups", groups: ["ops"] }]
            : [],
      }) as unknown as AegisProject,
  );
  show(null, caKeys, bob, projects);
  const rows = () =>
    screen.getAllByRole("link", { name: /^Open app-/ }).map((a) => a.ariaLabel);
  expect(rows()).toHaveLength(10);
  press("Next");
  expect(rows()).toEqual(["Open app-11", "Open app-12", "Open app-13"]);
  screen.getByText("Only /api/* · app-13.example.com");
  fireEvent.change(screen.getByLabelText("Search projects"), {
    target: { value: "app-7" },
  });
  await waitFor(() => expect(rows()).toEqual(["Open app-7"]));
});

it("says once that a user has no way to sign in, and counts what opens", () => {
  const projects = [1, 2].map(
    (id) =>
      ({
        id,
        name: `app-${id}`,
        domains: [`app-${id}.example.com`],
        enabled: true,
        auth_mode: "protected",
        sso_enabled: id === 1,
        mtls_enabled: id === 2,
        groups: ["dev"],
        rest_access: "groups",
        rules: [],
      }) as unknown as AegisProject,
  );
  show(null, caKeys, { ...bob, token: null, mtls: null }, projects);
  screen.getByText("0 of 2");
  screen.getByText("No sign-in method yet");
  expect(screen.queryByText("Not yet")).toBeNull();
  cleanup();
  show(null, caKeys, { ...bob, sso: { user_id: 2, updated_at: "" } }, projects);
  screen.getByText("1 of 2");
  screen.getByText("Not yet");
});
