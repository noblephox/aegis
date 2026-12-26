import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ProjectFormScreen } from "@/app/(panel)/_components/project-form-screen";
import type { AegisProject } from "@/lib/aegis-api";

vi.mock("next/navigation", () => ({
  usePathname: () => "/projects/2",
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    refresh: vi.fn(),
    back: vi.fn(),
    prefetch: vi.fn(),
  }),
  useSearchParams: () => new URLSearchParams(),
}));

const wiki: AegisProject = {
  id: 2,
  name: "wiki",
  domain: "wiki.example.com",
  upstream: "127.0.0.1:3000",
  enabled: true,
  auth_mode: "protected",
  mtls_enabled: false,
  sso_enabled: true,
  token_enabled: false,
  groups: ["ops"],
  groups_match: "any",
  public_paths: [],
  note: "",
  version: 3,
  created_at: "2026-12-01T00:00:00Z",
  updated_at: "2026-12-01T00:00:00Z",
  caddyfile_preview: "",
  env: [],
  loopback_warning: false,
};

let sent: { method: string; body: unknown }[] = [];
let answer: (method: string) => { status?: number; body: unknown };

beforeEach(() => {
  sent = [];
  answer = () => ({ body: { project: wiki } });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      if (init?.body)
        sent.push({ method, body: JSON.parse(String(init.body)) });
      const { status = 200, body } = answer(method);
      return new Response(JSON.stringify(body), { status });
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const show = (initial = wiki, panelDomain = "aegis.example.com") =>
  render(
    <ProjectFormScreen
      serverDomain="example.com"
      panelDomain={panelDomain}
      ssoEnabled
      availableGroups={[]}
      operator={null}
      initial={initial}
    />,
  );
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const press = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));

describe("the project form", () => {
  it("sends only what was changed, with the version it started from", async () => {
    show();
    type("Note", "hello");
    press("Save");
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].body).toEqual({ note: "hello", version: 3 });
  });

  it("disables with nothing else", async () => {
    show();
    type("Note", "not saved");
    press("Disable");
    fireEvent.click(
      await screen.findByRole("button", { name: "Disable project" }),
    );
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].body).toEqual({ enabled: false });
  });

  it("keeps a colleague's change and the typed text", async () => {
    const theirs = { ...wiki, version: 4, mtls_enabled: true };
    answer = (method) =>
      method === "PUT"
        ? { status: 409, body: { detail: "changed", code: "changed" } }
        : { body: { project: theirs } };
    show();
    type("Note", "hello");
    press("Save");
    // The bar is drawn outside the form.
    await screen.findByText(
      /someone else changed this project meanwhile \(mTLS\)/,
    );
    expect(screen.getByLabelText<HTMLInputElement>("Note").value).toBe("hello");
    // Once the first save has let go of the button.
    await waitFor(() => {
      if (sent.length < 2) press("Save");
      expect(sent).toHaveLength(2);
    });
    expect(sent[1].body).toEqual({ note: "hello", version: 4 });
  });

  it("asks before a site is opened to everyone", async () => {
    show();
    fireEvent.click(screen.getByText("Everyone (public)"));
    press("Save");
    await screen.findByText("Open wiki to everyone?");
    expect(sent).toHaveLength(0);
  });

  it("knows the panel's own project though nobody is signed in", async () => {
    show(wiki, wiki.domain);
    type("Upstream", "127.0.0.1:3999");
    press("Save");
    await screen.findByText("Type this to confirm:");
    expect(sent).toHaveLength(0);
  });
});
