import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ProjectFormScreen } from "@/app/(panel)/_components/project-form-screen";
import type { AegisProject, DomainsResponse, UsedName } from "@/lib/aegis-api";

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
  domains: ["wiki.example.com", "docs.example.org"],
  server: "",
  upstream: "127.0.0.1:3000",
  enabled: true,
  auth_mode: "protected",
  mtls_enabled: false,
  sso_enabled: true,
  token_enabled: false,
  groups: ["ops"],
  groups_match: "any",
  rules: [],
  rest_access: "groups",
  note: "",
  version: 3,
  created_at: "2026-12-01T00:00:00Z",
  updated_at: "2026-12-01T00:00:00Z",
  caddyfile_preview: "",
  env: [],
  loopback_warning: false,
};

const names: DomainsResponse = {
  domains: [
    {
      name: "example.com",
      primary: true,
      dns: "manual",
      auto_dns: true,
      certificates: "port80",
      hosts: [
        { host: "wiki.example.com", project: "wiki", state: "ok" },
        { host: "shop.example.com", project: "shop", state: "ok" },
      ],
    },
    {
      name: "example.org",
      primary: false,
      dns: "manual",
      auto_dns: true,
      certificates: "port80",
      hosts: [{ host: "docs.example.org", project: "wiki", state: "ok" }],
    },
  ],
  other_hosts: [],
  server_ips: [],
};

let sent: { method: string; body: unknown }[] = [];
let away: UsedName[] = [];
let answer: (method: string) => { status?: number; body: unknown };

beforeEach(() => {
  // jsdom has none.
  Element.prototype.scrollIntoView = vi.fn();
  sent = [];
  away = [];
  answer = () => ({ body: { project: wiki } });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      if (path.endsWith("/domains"))
        return Response.json({
          domains: [],
          other_hosts: away,
          server_ips: [],
        });
      if (path.endsWith("/servers"))
        return Response.json({ tunnel: {}, servers: [] });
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

const show = (initial = wiki, panelId = 1) =>
  render(
    <ProjectFormScreen
      serverDomain="example.com"
      panelId={panelId}
      servers={["home"]}
      names={names}
      ssoEnabled
      availableGroups={[]}
      operator={null}
      initial={initial}
    />,
  );
const type = (label: string | RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const pickDomain = (name: string) => {
  if (!screen.queryByRole("listbox"))
    fireEvent.click(screen.getByLabelText("Domains"));
  fireEvent.click(screen.getByRole("option", { name }));
};
const press = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));

describe("the project form", () => {
  it("keeps two added paths apart when the project was public in between", () => {
    show();
    const add = (path: string) => {
      press("Add path");
      const fields = screen.getAllByLabelText("Path");
      fireEvent.change(fields[fields.length - 1], { target: { value: path } });
    };
    const paths = () =>
      screen.queryAllByLabelText<HTMLInputElement>("Path").map((f) => f.value);
    const before = paths();
    add("/first/*");
    fireEvent.click(screen.getByRole("radio", { name: "Everyone (public)" }));
    expect(screen.queryByText("Access by path")).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: "Signed-in users" }));
    add("/second/*");
    // Typing in one, or taking it out, must not touch the other.
    expect(paths()).toEqual([...before, "/first/*", "/second/*"]);
    press("Remove /second/*");
    expect(paths()).toEqual([...before, "/first/*"]);
  });

  it("has its first address in the header, the others in a menu", () => {
    show();
    const header = screen.getByRole("heading", { level: 1 }).closest("header")!;
    const links = [...header.querySelectorAll('a[target="_blank"]')];
    expect(links.map((a) => a.getAttribute("href"))).toEqual([
      `https://${wiki.domains[0]}`,
    ]);
    expect(within(header).queryByText(/^\d+ more$/) !== null).toBe(
      wiki.domains.length > 1,
    );
    // To open, to set up, to change: what deletes it stands last.
    const names = [
      ...header.querySelectorAll(
        '[data-slot="page-actions"] [data-slot="button"]',
      ),
    ];
    expect(names.at(-1)?.textContent).toBe("Delete");
    expect(names.at(-2)?.textContent).toBe("Disable");
    cleanup();
    // A disabled project has nothing to open.
    show({ ...wiki, enabled: false });
    expect(document.querySelector('header a[target="_blank"]')).toBeNull();
  });

  it("sends only what was changed, with the version it started from", async () => {
    show();
    type(/^Note/, "hello");
    press("Save");
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].body).toEqual({ note: "hello", version: 3 });
  });

  it("ticks domains in a list", async () => {
    show();
    pickDomain("docs.example.org");
    pickDomain("docs.example.org");
    expect(screen.getByText("No changes yet")).toBeTruthy();
    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "w" },
    });
    pickDomain("w.example.com");
    pickDomain("wiki.example.com");
    press("Save");
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].body).toEqual({
      domains: ["docs.example.org", "w.example.com"],
      version: 3,
    });
  });

  it("offers no name that another project has", () => {
    show();
    fireEvent.click(screen.getByLabelText("Domains"));
    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "shop" },
    });
    const taken = screen.getByRole<HTMLButtonElement>("option", {
      name: /shop.example.com/,
    });
    expect(taken.disabled).toBe(true);
    expect(taken.textContent).toContain("Used by shop");
  });

  it("says why it offers no name, and adds a domain over the form", async () => {
    show();
    type(/^Note/, "typed");
    fireEvent.click(screen.getByLabelText("Domains"));
    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "wiki.example.net" },
    });
    screen.getByText("wiki.example.net is under none of your domains");
    fireEvent.click(screen.getByRole("option", { name: "Add another domain" }));
    await screen.findByRole("dialog", { name: "Add a domain" });
    expect(screen.getByLabelText<HTMLInputElement>("Domain").value).toBe(
      "example.net",
    );
    expect(screen.getByLabelText<HTMLInputElement>(/^Note/).value).toBe(
      "typed",
    );
  });

  it("can do without domains", async () => {
    show();
    pickDomain("docs.example.org");
    pickDomain("wiki.example.com");
    screen.getByText("None: Caddy does not serve it");
    press("Save");
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].body).toEqual({ domains: [], version: 3 });
  });

  it("says why people cannot open the site", async () => {
    away = [{ host: "docs.example.org", project: "wiki", state: "missing" }];
    show();
    await screen.findByText("Not every domain works");
    cleanup();
    show({ ...wiki, domains: [], groups: [] });
    screen.getByText("People can't open it now");
    screen.getByText(/It has no domains/);
    screen.getByText("No group is allowed in, so nobody gets in.");
    screen.getByText("No domains");
  });

  it("shows a refused domain at its field", async () => {
    answer = () => ({
      status: 400,
      body: {
        detail:
          '"new.example.org" is under none of the domains here. Add its domain first: sudo aegis domains add <domain>',
      },
    });
    show();
    fireEvent.click(screen.getByLabelText("Domains"));
    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "new.example.org" },
    });
    pickDomain("new.example.org");
    press("Save");
    await screen.findByText(/Add the domain of new.example.org under Domains/);
    expect(screen.getByLabelText("Domains").getAttribute("aria-invalid")).toBe(
      "true",
    );
  });

  it("disables with nothing else", async () => {
    show();
    type(/^Note/, "not saved");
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
    type(/^Note/, "hello");
    press("Save");
    // The bar is drawn outside the form.
    await screen.findByText(
      /someone else changed this project meanwhile\. New here: mTLS\./,
    );
    expect(screen.getByLabelText<HTMLInputElement>(/^Note/).value).toBe(
      "hello",
    );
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
    show(wiki, wiki.id);
    type("Upstream", "127.0.0.1:3999");
    press("Save");
    await screen.findByText("Type this to confirm:");
    expect(sent).toHaveLength(0);
  });

  it("keeps what is typed while a save runs", async () => {
    answer = () => ({ body: { project: { ...wiki, name: "Wiki 2" } } });
    show();
    type("Name", "Wiki 2");
    press("Save");
    type(/^Note/, "typed later");
    await screen.findByText("1 change");
    expect(screen.getByLabelText<HTMLInputElement>(/^Note/).value).toBe(
      "typed later",
    );
    expect(screen.getByLabelText<HTMLInputElement>("Name").value).toBe(
      "Wiki 2",
    );
  });

  it("marks wrong fields in plain words before it sends anything", async () => {
    show();
    type("Upstream", "127.0.0.1:70000");
    press("Save");
    await screen.findByText("The port must be from 1 to 65535");
    expect(document.activeElement).toBe(screen.getByLabelText("Upstream"));
    expect(sent).toHaveLength(0);
    type("Upstream", "127.0.0.1:7000");
    expect(screen.queryByText("The port must be from 1 to 65535")).toBeNull();
  });

  it("looks at the server when the answer to a save is lost", async () => {
    answer = (method) =>
      method === "PUT"
        ? { status: 504, body: {} }
        : { body: { project: { ...wiki, note: "hello", version: 4 } } };
    show();
    type(/^Note/, "hello");
    press("Save");
    await screen.findByText("No changes yet", {}, { timeout: 3000 });
    expect(screen.queryByText(/may or may not/)).toBeNull();
  });

  it("takes its own change for saved when the browser sent it twice", async () => {
    answer = (method) =>
      method === "PUT"
        ? { status: 409, body: { detail: "changed", code: "changed" } }
        : { body: { project: { ...wiki, note: "hello", version: 4 } } };
    show();
    type(/^Note/, "hello");
    press("Save");
    await screen.findByText("No changes yet");
    expect(screen.queryByText(/someone else/)).toBeNull();
  });

  it("says why an older Aegis cannot take a save", async () => {
    show({ ...wiki, version: undefined as unknown as number });
    type(/^Note/, "hello");
    press("Save");
    await screen.findByText(/older than this panel, so nothing was changed/);
    expect(sent).toHaveLength(0);
    expect(screen.getByLabelText<HTMLInputElement>(/^Note/).value).toBe(
      "hello",
    );
  });

  const groups = (...names: string[]) =>
    names.map((name) => ({
      name,
      description: "",
      default_users: false,
      default_projects: name === "everyone",
      user_count: 0,
      project_count: 0,
      created_at: "2026-12-01T00:00:00Z",
    }));
  const pathOf = (i: number) =>
    screen.getAllByLabelText<HTMLInputElement>("Path")[i];
  const typePath = (i: number, value: string) =>
    fireEvent.change(pathOf(i), { target: { value } });

  it("sends the paths in their order", async () => {
    const rule = (path: string, ...names: string[]) => ({
      path,
      access: "groups" as const,
      groups: names,
    });
    show({ ...wiki, rules: [rule("/a/*", "ops"), rule("/b/*", "dev")] });
    fireEvent.keyDown(screen.getByRole("button", { name: "Move /b/*" }), {
      key: "ArrowUp",
    });
    press("Add path");
    typePath(2, " /healthz ");
    fireEvent.click(screen.getAllByRole("radio", { name: "Anyone" })[2]);
    press("Save");
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].body).toEqual({
      rules: [
        rule("/b/*", "dev"),
        rule("/a/*", "ops"),
        { path: "/healthz", access: "anyone", groups: [] },
      ],
      version: 3,
    });
  });

  it("puts paths together that two people added", async () => {
    const theirs = {
      ...wiki,
      version: 4,
      groups: ["ops", "qa"],
      rules: [{ path: "/theirs/*", access: "groups" as const, groups: ["qa"] }],
    };
    answer = (method) =>
      method === "PUT"
        ? { status: 409, body: { detail: "changed", code: "changed" } }
        : { body: { project: theirs } };
    show();
    press("Add path");
    typePath(0, "/mine/*");
    press("Save");
    await screen.findByText(/New here: \/theirs\/\* added, Allowed groups\./);
    expect([pathOf(0).value, pathOf(1).value]).toEqual([
      "/mine/*",
      "/theirs/*",
    ]);
    await waitFor(() => {
      // The form that the test before left dirty may still ask in jsdom.
      if (sent.length < 2)
        fireEvent.click(
          screen.getByRole("button", { name: "Save", hidden: true }),
        );
      expect(sent).toHaveLength(2);
    });
    const body = sent[1].body as {
      rules: { path: string }[];
      groups?: string[];
    };
    expect(body.rules.map((r) => r.path)).toEqual(["/mine/*", "/theirs/*"]);
    expect(body.groups).toBeUndefined();
  });

  it("goes to a wrong path, and warns quietly of one that never counts", async () => {
    show();
    press("Add path");
    press("Add path");
    typePath(0, "/api/*");
    typePath(1, "/api/x");
    screen.getByText("Never used: /api/* above already takes it.");
    typePath(1, "api");
    press("Save");
    await screen.findByText("Start the path with /");
    expect(document.activeElement).toBe(pathOf(1));
    expect(sent).toHaveLength(0);
  });

  it("says that Aegis left the paths out when it does not know them", async () => {
    const old = { ...wiki, version: 4 } as Partial<AegisProject>;
    delete old.rules;
    answer = () => ({ body: { project: old } });
    show();
    press("Add path");
    typePath(0, "/api/*");
    press("Save");
    await screen.findByText(/Saved, but without the access by path/);
  });

  it("starts a new project with the groups that every new one gets", async () => {
    render(
      <ProjectFormScreen
        serverDomain="example.com"
        panelId={1}
        names={names}
        ssoEnabled
        availableGroups={groups("everyone", "ops")}
        operator={null}
      />,
    );
    type("Name", "Shop");
    type("Upstream", "127.0.0.1:3000");
    press("Create");
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].body).toMatchObject({
      groups: ["everyone"],
      rules: [],
      rest_access: "groups",
    });
  });

  it("shows the secret of the .env only when asked", async () => {
    const env = ["AUTH_MODE=headers", "PROXY_SECRET=<hidden>"];
    answer = () => ({
      body: { project: { ...wiki, env: [env[0], "PROXY_SECRET=made-up"] } },
    });
    show({ ...wiki, env });
    press("Show .env");
    await screen.findByText(/PROXY_SECRET=••••/);
    expect(screen.queryByRole("button", { name: "Copy .env" })).toBeNull();
    press("Show secret");
    await screen.findByText(/PROXY_SECRET=made-up/);
    screen.getByRole("button", { name: "Copy .env" });
  });
});
