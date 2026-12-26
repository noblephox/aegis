import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SettingsScreen } from "@/app/(panel)/_components/settings-screen";
import type { LogPolicyResponse, SSOConfig } from "@/lib/aegis-api";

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

let sent: { path: string; body: unknown }[] = [];
beforeEach(() => {
  sent = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init?: RequestInit) => {
      if (init?.body) sent.push({ path, body: JSON.parse(String(init.body)) });
      const body = path.endsWith("/sso") ? { ...sso, env: [] } : logs;
      return new Response(JSON.stringify(body));
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const show = (config = sso) =>
  render(
    <SettingsScreen
      domain="example.com"
      method="mtls"
      initialSSO={config}
      initialLogs={logs}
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
      expect.arrayContaining([
        { host: "auth.example.com", session_ttl_sec: 7200 },
        { log_ttl_days: 31 },
      ]),
    );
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
    screen.getByText(/docker compose up -d/);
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
