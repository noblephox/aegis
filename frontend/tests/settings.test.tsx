import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SettingsScreen } from "@/app/(panel)/_components/settings-screen";
import type { Addresses, LogPolicyResponse, SSOConfig } from "@/lib/aegis-api";

vi.mock("next/navigation", () => ({
  usePathname: () => "/settings",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

const sso: SSOConfig = {
  enabled: true,
  state: "active",
  host: "auth.example.com",
  cookie_domain: ".example.com",
  session_ttl_sec: 5400,
  portal_port: 3200,
};
const logs: LogPolicyResponse = {
  policy: {
    audit_ttl_days: 90,
    audit_max_mb: 50,
    log_ttl_days: 30,
    log_max_size_mb: 25,
    log_max_total_mb: 200,
    caddy_access_logs: true,
  },
  log_dir: "/var/log/aegis",
  audit_stats: { count: 1, bytes: 10 },
  daemon_logs: { files: 1, bytes: 10 },
  caddy_logs: { files: 1, bytes: 10 },
};

const found: Addresses = {
  ipv4: {
    mode: "auto",
    address: "",
    found: "203.0.113.5",
    check: { state: "here", detail: "" },
  },
  ipv6: {
    mode: "auto",
    address: "",
    found: "",
    check: { state: "unconfirmed", detail: "" },
  },
};

let sent: { path: string; body: unknown }[] = [];
let asked: string[] = [];
let ssoNow = sso;
beforeEach(() => {
  sent = [];
  asked = [];
  ssoNow = sso;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init?: RequestInit) => {
      if (init?.body) sent.push({ path, body: JSON.parse(String(init.body)) });
      asked.push(`${init?.method ?? "GET"} ${path}`);
      const body = path.includes("/addresses")
        ? init?.body
          ? {
              ...found,
              ipv6: {
                mode: "set",
                address: "2001:db8::1",
                found: "",
                check: { state: "other", detail: "" },
              },
            }
          : found
        : path.includes("/sso")
          ? { ...ssoNow, env: path.includes("reveal") ? ["PORT=3200"] : [] }
          : logs;
      return new Response(JSON.stringify(body));
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const show = (config = sso, addresses: Addresses | null = null) =>
  render(
    <SettingsScreen
      domain="example.com"
      method="mtls"
      operator={null}
      caKeys={[]}
      initialSSO={config}
      initialLogs={logs}
      initialAddresses={addresses}
    />,
  );
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe("settings", () => {
  it("shows a lifetime exactly and has nothing to save untouched", () => {
    show();
    expect(
      screen.getByLabelText<HTMLInputElement>("Session lifetime").value,
    ).toBe("90m");
    for (const save of screen.getAllByRole("button", { name: "Save" }))
      expect(save.matches(":disabled, [aria-disabled=true]")).toBe(true);
  });

  it("sends only the edited fields", async () => {
    show();
    type("Session lifetime", "2h");
    type("Keep log files (days)", "31");
    for (const save of screen.getAllByRole("button", { name: "Save" }))
      fireEvent.click(save);
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent.map((s) => s.body)).toEqual(
      expect.arrayContaining([{ session_ttl_sec: 7200 }, { log_ttl_days: 31 }]),
    );
  });

  it("asks before shorter limits delete the audit log", async () => {
    show();
    type("Keep audit log (days)", "9");
    fireEvent.click(screen.getAllByRole("button", { name: "Save" })[1]);
    await screen.findByText(/Audit entries older than 9 days are deleted/);
    expect(sent).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Save and delete" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].body).toEqual({ audit_ttl_days: 9 });
  });

  it("shows the .env without a write", async () => {
    ssoNow = { ...sso, host: "login.example.com" };
    show();
    fireEvent.click(screen.getByRole("button", { name: "Show .env" }));
    // In a popup, the secret hidden until it is asked for.
    await screen.findByText(/PORT=3200/);
    expect(asked).toEqual(["GET /api/sso?reveal_secret=1"]);
    expect(
      screen.getByLabelText<HTMLInputElement>("Portal hostname").value,
    ).toBe("login.example.com");
  });

  it("does not move a portal that somebody else has just changed", async () => {
    ssoNow = { ...sso, enabled: false, state: "off" };
    show();
    type("Portal port", "3999");
    fireEvent.click(screen.getAllByRole("button", { name: "Save" })[0]);
    await screen.findByText(/changed meanwhile, so nothing was saved/);
    expect(sent).toHaveLength(0);
  });

  it("keeps what is typed while a save runs", async () => {
    show();
    type("Keep log files (days)", "31");
    type("Session lifetime", "2h");
    for (const save of screen.getAllByRole("button", { name: "Save" }))
      fireEvent.click(save);
    type("Keep log files (days)", "60");
    type("Session lifetime", "3h");
    await waitFor(() => expect(sent).toHaveLength(2));
    await new Promise((done) => setTimeout(done, 50));
    expect(
      screen.getByLabelText<HTMLInputElement>("Keep log files (days)").value,
    ).toBe("60");
    expect(
      screen.getByLabelText<HTMLInputElement>("Session lifetime").value,
    ).toBe("3h");
  });

  it("changes nothing on an older Aegis, and says why", async () => {
    show({ ...sso, older: true });
    type("Session lifetime", "2h");
    fireEvent.click(screen.getAllByRole("button", { name: "Save" })[0]);
    await screen.findByText(/older than this panel, so nothing was changed/);
    fireEvent.click(screen.getByRole("button", { name: "Show .env" }));
    await screen.findByText(/cannot show it here/);
    expect(asked).toHaveLength(0);
  });

  it("asks before an active portal moves", async () => {
    show();
    type("Portal port", "3999");
    fireEvent.click(screen.getAllByRole("button", { name: "Save" })[0]);
    await screen.findByText("Move the SSO portal?");
    expect(sent).toHaveLength(0);
  });

  it("says what a waiting portal waits for and how to start it", () => {
    show({
      ...sso,
      enabled: false,
      state: "waiting",
      reason: "Nothing answers at 127.0.0.1:3200 yet.",
    });
    screen.getByText(/Nothing answers at 127.0.0.1:3200 yet/);
    screen.getByText("sudo aegis modules install sso");
  });

  it("marks the passphrase that does not match", async () => {
    show();
    type("Backup passphrase", "long enough");
    type("Repeat passphrase", "another one");
    fireEvent.click(screen.getByRole("button", { name: "Download backup" }));
    await screen.findByText("The passphrases are not the same");
    expect(sent).toHaveLength(0);
  });
});

describe("this server's addresses", () => {
  /** The test machine may be busy. */
  const SLOW = { timeout: 10_000 };
  it("changes one family, once its address looks right", async () => {
    show(sso, found);
    screen.getByText("Leads here");
    screen.getByText("None found");
    fireEvent.click(screen.getAllByRole("radio", { name: "Set" })[1]);
    const field = screen
      .getAllByLabelText("IPv6 address")
      .find((el) => el.tagName === "INPUT")!;
    const save = () => {
      const row = field.closest("form")!;
      fireEvent.click(within(row).getByRole("button", { name: "Save" }));
    };
    fireEvent.change(field, { target: { value: "203.0.113.9" } });
    save();
    await screen.findByText("Enter an address like 2001:db8::10");
    expect(sent).toHaveLength(0);
    fireEvent.change(field, { target: { value: "2001:db8::1" } });
    await waitFor(() => {
      // Once the first press has let go of the button.
      if (sent.length === 0) save();
      expect(sent[0]?.body).toEqual({
        ipv6: { mode: "set", address: "2001:db8::1" },
      });
    });
    await screen.findByText("Leads elsewhere");
  });

  const row = (label: string) => {
    const mode = screen.getByRole("radiogroup", { name: `${label} address` });
    return within(mode.closest("form")!);
  };
  const set = (label: string, address: string) => {
    fireEvent.click(row(label).getByRole("radio", { name: "Set" }));
    fireEvent.change(row(label).getByRole("textbox"), {
      target: { value: address },
    });
  };
  /** Answers each PUT only when told to; reads get what is `found`. */
  const holdSaves = () => {
    const open: { family: string; send: (body: unknown) => void }[] = [];
    vi.mocked(fetch).mockImplementation((_, init) =>
      init?.body
        ? new Promise((resolve) =>
            open.push({
              family: Object.keys(JSON.parse(String(init.body)))[0],
              send: (body) => resolve(Response.json(body)),
            }),
          )
        : Promise.resolve(Response.json(found)),
    );
    return open;
  };
  const saved = (address: string) => ({
    mode: "set",
    address,
    found: "",
    check: { state: "here", detail: "" },
  });

  it("keeps what is typed while a save is on its way", async () => {
    const open = holdSaves();
    show(sso, found);
    set("IPv4", "198.51.100.1");
    fireEvent.click(row("IPv4").getByRole("button", { name: "Save" }));
    await waitFor(() => expect(open).toHaveLength(1));
    set("IPv4", "198.51.100.22");
    open[0].send({ ...found, ipv4: saved("198.51.100.1") });
    // Once the answer is in, Save can be pressed again: for the newer text.
    await waitFor(() => {
      fireEvent.click(row("IPv4").getByRole("button", { name: "Save" }));
      expect(open).toHaveLength(2);
    }, SLOW);
    expect(row("IPv4").getByRole<HTMLInputElement>("textbox").value).toBe(
      "198.51.100.22",
    );
  });

  it("keeps a choice that is put back while a save is on its way", async () => {
    const open = holdSaves();
    show(sso, found);
    fireEvent.click(row("IPv4").getByRole("radio", { name: "Off" }));
    fireEvent.click(row("IPv4").getByRole("button", { name: "Save" }));
    await waitFor(() => expect(open).toHaveLength(1));
    // It can't be taken back any more.
    expect(
      row("IPv4").getByRole<HTMLButtonElement>("button", { name: "Discard" })
        .disabled,
    ).toBe(true);
    fireEvent.click(row("IPv4").getByRole("radio", { name: "Automatic" }));
    open[0].send({
      ...found,
      ipv4: { ...found.ipv4, mode: "off", address: "" },
    });
    await waitFor(
      () =>
        expect(
          row("IPv4").getByRole<HTMLButtonElement>("button", {
            name: "Discard",
          }).disabled,
        ).toBe(false),
      SLOW,
    );
    expect(
      row("IPv4")
        .getByRole("radio", { name: "Automatic" })
        .getAttribute("aria-checked"),
    ).toBe("true");
  });

  it("reads what is wrong with an address at its field", async () => {
    show(sso, found);
    set("IPv4", "nonsense");
    fireEvent.click(row("IPv4").getByRole("button", { name: "Save" }));
    const field = row("IPv4").getByRole("textbox");
    await waitFor(() =>
      expect(field.getAttribute("aria-invalid")).toBe("true"),
    );
    const said = document.getElementById(
      field.getAttribute("aria-describedby")!,
    )!;
    expect(said.getAttribute("data-slot")).toBe("field-error");
  });

  it("takes from an answer only the address that was saved", async () => {
    const open = holdSaves();
    show(sso, found);
    set("IPv4", "198.51.100.1");
    set("IPv6", "2001:db8::1");
    fireEvent.click(row("IPv4").getByRole("button", { name: "Save" }));
    fireEvent.click(row("IPv6").getByRole("button", { name: "Save" }));
    await waitFor(() => expect(open).toHaveLength(2));
    const [v4, v6] = ["ipv4", "ipv6"].map((f) =>
      open.find((o) => o.family === f)!,
    );
    v6.send({
      ipv4: saved("198.51.100.1"),
      ipv6: saved("2001:db8::1"),
    });
    const done = (label: string) =>
      waitFor(() =>
        expect(
          row(label).queryByRole("button", { name: "Discard" }),
        ).toBeNull(),
      );
    await done("IPv6");
    // Written before the other one, arrived after it.
    v4.send({ ...found, ipv4: saved("198.51.100.1") });
    await done("IPv4");
    expect(row("IPv6").getByRole<HTMLInputElement>("textbox").value).toBe(
      "2001:db8::1",
    );
  });

  it("a choice that was put back is no edit: the row follows the server", async () => {
    let now: Addresses = found;
    vi.mocked(fetch).mockImplementation(async () => Response.json(now));
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      show(sso, found);
      fireEvent.click(row("IPv4").getByRole("radio", { name: "Set" }));
      row("IPv4").getByRole("button", { name: "Discard" });
      fireEvent.click(row("IPv4").getByRole("radio", { name: "Automatic" }));
      now = { ...found, ipv4: { ...found.ipv4, mode: "off" } };
      await vi.advanceTimersByTimeAsync(31_000);
      await waitFor(() =>
        expect(
          row("IPv4")
            .getByRole("radio", { name: "Off" })
            .getAttribute("aria-checked"),
        ).toBe("true"),
      );
      expect(row("IPv4").queryByRole("button", { name: "Save" })).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("says when it could not check again", async () => {
    vi.mocked(fetch).mockImplementation(async () =>
      Response.json({ detail: "The daemon is down." }, { status: 503 }),
    );
    show(sso, found);
    await screen.findByText(/Could not check again/);
    screen.getByText("Leads here");
  });

  it("is left out with a daemon that does not have them", () => {
    show();
    expect(screen.queryByText("This server's addresses")).toBeNull();
  });
});
