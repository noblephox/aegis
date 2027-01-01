import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DomainDetailScreen } from "@/app/(panel)/_components/domain-detail-screen";
import { DomainsScreen } from "@/app/(panel)/_components/domains-screen";
import { ServersScreen } from "@/app/(panel)/_components/servers-screen";
import type {
  AegisProject,
  DomainDetail,
  DomainsResponse,
  DomainToken,
  ServersResponse,
  UsedName,
} from "@/lib/aegis-api";
import { domainState } from "@/lib/names";

vi.mock("next/navigation", () => ({
  usePathname: () => "/domains",
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    refresh: vi.fn(),
    back: vi.fn(),
    prefetch: vi.fn(),
  }),
  useSearchParams: () => new URLSearchParams(),
}));

const domains: DomainsResponse = {
  domains: [
    {
      name: "example.com",
      primary: true,
      dns: "manual",
      auto_dns: true,
      certificates: "port80",
      hosts: [
        {
          host: "wiki.example.com",
          project: "wiki",
          state: "missing",
          detail: "Make this DNS record: wiki.example.com  A  203.0.113.5",
        },
      ],
    },
    {
      name: "example.org",
      primary: false,
      dns: "cloudflare",
      auto_dns: true,
      certificates: "port80",
      hosts: [],
    },
  ],
  other_hosts: [],
  server_ips: ["203.0.113.5"],
};
const servers: ServersResponse = {
  tunnel: {
    enabled: true,
    running: true,
    port: 51821,
    endpoint: "203.0.113.5:51821",
    error: "",
  },
  servers: [
    {
      name: "home",
      state: "offline",
      version: "v2.3.0",
      projects: [{ name: "nas", upstream: "127.0.0.1:5000" }],
    },
  ],
};

let sent: { method: string; path: string; body?: unknown }[] = [];
let answer: (path: string) => unknown;
beforeEach(() => {
  sent = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      if (method !== "GET")
        sent.push({
          method,
          path,
          body: init?.body ? JSON.parse(String(init.body)) : undefined,
        });
      return new Response(JSON.stringify(answer(path)));
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const press = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));

describe("the domains page", () => {
  it("lists domains with one state each, and opens them", () => {
    render(<DomainsScreen initial={domains} projectIds={{ wiki: 2 }} />);
    screen.getAllByText("No DNS");
    screen.getAllByText("Not used");
    expect(
      screen
        .getAllByRole("link", { name: "Open example.org" })[0]
        .getAttribute("href"),
    ).toBe("/domains/example.org");
  });

  it("does not take a domain that is here for a new one", async () => {
    render(<DomainsScreen initial={domains} projectIds={{}} />);
    press("Add domain");
    fireEvent.change(await screen.findByLabelText("Domain"), {
      target: { value: "example.org" },
    });
    const all = screen.getAllByRole("button", { name: "Add domain" });
    fireEvent.click(all[all.length - 1]);
    await screen.findByText(/example.org is here already/);
    expect(sent).toHaveLength(0);
  });

  it("adds a domain at Cloudflare only with a token", async () => {
    answer = () => domains;
    render(<DomainsScreen initial={domains} projectIds={{}} />);
    press("Add domain");
    fireEvent.change(await screen.findByLabelText("Domain"), {
      target: { value: "Example.net." },
    });
    fireEvent.click(screen.getByText("Aegis makes them"));
    const add = () => {
      const all = screen.getAllByRole("button", { name: "Add domain" });
      fireEvent.click(all[all.length - 1]);
    };
    add();
    await screen.findByText("Paste a Cloudflare API token");
    expect(sent).toHaveLength(0);
    fireEvent.change(screen.getByLabelText("Cloudflare API token"), {
      target: { value: " cf-secret " },
    });
    add();
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({
      method: "PUT",
      path: "/api/domains/example.net",
      body: { dns: "cloudflare", token: "cf-secret" },
    });
  });
});

describe("the page of a domain", () => {
  const detail = (over: Partial<DomainDetail>): DomainDetail => ({
    domain: domains.domains[0],
    records: [],
    records_error: "",
    server_ips: ["203.0.113.5"],
    ...over,
  });
  const connected = (
    state: DomainToken["state"],
    detailText?: string,
  ): DomainDetail["domain"] => ({
    ...domains.domains[1],
    cloudflare: {
      state,
      detail: detailText,
      zone: "example.org",
      checked_at: "2026-12-28T10:00:00Z",
    },
  });

  it("says which record to make, and connects Cloudflare with a token", async () => {
    answer = (path) => (path.endsWith("example.com") ? detail({}) : domains);
    render(
      <DomainDetailScreen initial={detail({})} projectIds={{ wiki: 2 }} />,
    );
    screen.getByText("Not connected");
    screen.getAllByText("Leads nowhere");
    screen.getByText("*.example.com");
    screen.getByText("203.0.113.5");
    // The primary domain stays, and there are no records to read.
    expect(screen.queryByRole("button", { name: "Remove" })).toBeNull();
    expect(screen.queryByText("All DNS records")).toBeNull();

    press("Connect Cloudflare");
    fireEvent.change(await screen.findByLabelText("Cloudflare API token"), {
      target: { value: " cf-secret " },
    });
    press("Check and save");
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({
      method: "PUT",
      path: "/api/domains/example.com",
      body: { dns: "cloudflare", token: "cf-secret", new: false },
    });
  });

  it("changes who makes the records and where certificates come from", async () => {
    const domain = connected("ok");
    answer = (path) =>
      path.endsWith("/example.org") ? detail({ domain }) : domains;
    render(<DomainDetailScreen initial={detail({ domain })} projectIds={{}} />);
    fireEvent.click(screen.getByRole("radio", { name: "By hand" }));
    // One at a time: the next goes out when the answer is there.
    fireEvent.click(screen.getByRole("radio", { name: "Cloudflare" }));
    await waitFor(() =>
      expect(sent[0]?.body).toEqual({
        dns: "cloudflare",
        new: false,
        auto_dns: false,
      }),
    );
    await waitFor(() =>
      expect(sent[1]?.body).toEqual({
        dns: "cloudflare",
        new: false,
        certificates: "cloudflare",
      }),
    );
  });

  it("shows the domain anew when somebody else changed it", async () => {
    const domain = connected("ok");
    vi.mocked(fetch).mockImplementation(async (_, init) =>
      init?.method === "PUT"
        ? Response.json(
            { detail: "Somebody else changed this domain meanwhile." },
            { status: 409 },
          )
        : Response.json(detail({ domain: { ...domain, auto_dns: false } })),
    );
    render(<DomainDetailScreen initial={detail({ domain })} projectIds={{}} />);
    fireEvent.click(screen.getByRole("radio", { name: "Port 80" }));
    fireEvent.click(screen.getByRole("radio", { name: "Cloudflare" }));
    await screen.findByText("Make one for each name yourself.");
  });

  it("shows every record, and who made it", () => {
    render(
      <DomainDetailScreen
        initial={detail({
          domain: connected("ok"),
          records: [
            {
              type: "MX",
              name: "example.org",
              content: "mx.example.net",
              priority: 10,
              proxied: false,
              ttl: 1,
              by_aegis: false,
            },
            {
              type: "A",
              name: "docs.example.org",
              content: "203.0.113.5",
              proxied: false,
              ttl: 120,
              by_aegis: true,
            },
          ],
        })}
        projectIds={{}}
      />,
    );
    screen.getByText("Token works");
    screen.getAllByText("10 mx.example.net");
    screen.getAllByText("Made by Aegis");
  });

  it("says what is wrong with the token", () => {
    render(
      <DomainDetailScreen
        initial={detail({
          domain: connected("refused", "Cloudflare does not accept the token."),
        })}
        projectIds={{}}
      />,
    );
    screen.getByText("Token refused");
    screen.getByText("Cloudflare does not accept the token.");
    screen.getAllByText("The records can't be read");
  });
});

describe("domainState", () => {
  const d = domains.domains;
  const host = (state: UsedName["state"]) => ({ ...d[0].hosts[0], state });
  it.each([
    ["lost", { ...d[0] }],
    ["partly", { ...d[0], hosts: [host("ok"), host("wrong")] }],
    ["ok", { ...d[0], hosts: [host("ok"), host("off")] }],
    ["unused", { ...d[0], hosts: [host("off")] }],
    [
      "certificate",
      {
        ...d[0],
        certificates: "cloudflare" as const,
        certificate: { state: "failed" as const, detail: "", not_after: null },
        hosts: [host("ok")],
      },
    ],
    [
      "refused",
      {
        ...d[0],
        cloudflare: { state: "refused" as const, checked_at: "" },
      },
    ],
  ])("%s", (state, domain) => {
    expect(domainState(domain)).toBe(state);
  });
});

describe("the servers page", () => {
  it("says a missing name under its field, and sends nothing", async () => {
    render(<ServersScreen initial={servers} projects={[]} />);
    press("Add server");
    const field = await screen.findByLabelText("Name");
    press("Make command");
    await screen.findByText(/name is missing/);
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(field.getAttribute("aria-describedby")).toBe("server-name-error");
    expect(sent).toEqual([]);
    fireEvent.change(field, { target: { value: "attic" } });
    expect(screen.queryByText(/name is missing/)).toBeNull();
  });

  it("says how to reach servers with SSH, and closes the way to one", async () => {
    const gate = {
      enabled: true,
      port: 2222,
      host: "hub.example.com",
      fingerprint: "SHA256:abc",
      error: "",
    };
    const open: ServersResponse = {
      tunnel: { ...servers.tunnel, ssh: gate },
      servers: servers.servers.map((s) => ({ ...s, ssh: "127.0.0.1:22" })),
    };
    answer = () => ({
      ...open,
      servers: open.servers.map((s) => ({ ...s, ssh: "" })),
    });
    render(<ServersScreen initial={open} projects={[]} />);
    screen.getByText("home.hub.example.com");
    press("SSH access");
    await screen.findByText(/ProxyJump hub\.example\.com:2222/);
    press("Done");
    fireEvent.click(await screen.findByRole("button", { name: /for home/ }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /SSH/ }));
    const field = await screen.findByLabelText("Address of its SSH server");
    fireEvent.change(field, { target: { value: "no port" } });
    press("Save");
    await screen.findByText(/address with a port/);
    expect(sent).toEqual([]);
    fireEvent.click(screen.getByRole("radio", { name: "Not reachable" }));
    press("Save");
    await screen.findByText("Not reachable", { selector: "dd *" });
    expect(sent).toEqual([
      { method: "PATCH", path: sent[0].path, body: { ssh: "" } },
    ]);
  });

  it("without SSH on this server there is nothing about it", () => {
    render(<ServersScreen initial={servers} projects={[]} />);
    expect(screen.queryByText(/SSH/)).toBeNull();
  });

  it("a new command for a connected server is not taken for a used one", async () => {
    const connected: ServersResponse = {
      ...servers,
      servers: servers.servers.map((s) => ({ ...s, state: "connected" })),
    };
    answer = (path) =>
      path.endsWith("/servers")
        ? connected
        : {
            ...connected,
            name: "home",
            command: "curl X | sudo bash",
            expires: "",
          };
    render(<ServersScreen initial={connected} projects={[]} />);
    fireEvent.click(screen.getAllByRole("button", { name: /home/ })[0]);
    fireEvent.click(await screen.findByRole("menuitem", { name: /command/i }));
    press("Make command");
    await screen.findByText(/Run this command on that server/);
    screen.getByRole("button", { name: "Close without copying" });
  });

  it("shows the command of a new server once", async () => {
    answer = (path) =>
      path.endsWith("/servers") && sent.length === 0
        ? servers
        : {
            ...servers,
            name: "attic",
            command: "curl X | sudo bash",
            expires: "",
          };
    render(
      <ServersScreen
        initial={servers}
        projects={[
          { id: 3, name: "nas", domains: ["nas.example.com"] } as AegisProject,
        ]}
      />,
    );
    screen.getByText("Offline");
    // What runs there is a project, and it says so.
    screen.getByText("Projects on it");
    expect(
      screen.getAllByRole("link", { name: /nas/ })[0].getAttribute("href"),
    ).toBe("/projects/3");
    press("Add server");
    fireEvent.change(await screen.findByLabelText("Name"), {
      target: { value: "Attic" },
    });
    press("Make command");
    await screen.findByText("Connect attic");
    expect(sent[0]).toMatchObject({ method: "POST", body: { name: "attic" } });
    // All of it can be read, and once it is copied there is nothing to lose.
    screen.getByText("curl X | sudo bash");
    screen.getByRole("button", { name: "Close without copying" });
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    press("Copy command");
    await screen.findByRole("button", { name: "Done" });
    expect(writeText).toHaveBeenCalledWith("curl X | sudo bash");
  });

  it("keeps a command that could not be copied, and takes one copied by hand", async () => {
    answer = (path) =>
      path.endsWith("/servers") && sent.length === 0
        ? servers
        : {
            ...servers,
            name: "attic",
            command: "curl X | sudo bash",
            expires: "",
          };
    render(<ServersScreen initial={servers} projects={[]} />);
    press("Add server");
    fireEvent.change(await screen.findByLabelText("Name"), {
      target: { value: "attic" },
    });
    press("Make command");
    const command = await screen.findByText("curl X | sudo bash");
    const writeText = vi.fn(async () => Promise.reject(new Error("no")));
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    press("Copy command");
    await waitFor(() => expect(writeText).toHaveBeenCalled());
    await act(async () => {});
    screen.getByRole("button", { name: "Close without copying" });
    fireEvent.copy(command);
    await screen.findByRole("button", { name: "Done" });
  });

  it("says how to install the tunnel while there is none", () => {
    render(
      <ServersScreen
        initial={{
          tunnel: { ...servers.tunnel, enabled: false },
          servers: [],
        }}
        projects={[]}
      />,
    );
    screen.getByText("sudo aegis modules install tunnel");
    expect(screen.queryByRole("button", { name: "Add server" })).toBeNull();
  });
});
