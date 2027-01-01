import {
  ApiError,
  query,
  requestRaw,
  segment,
  type Fetcher,
  type RequestOptions,
} from "@/lib/api";

export type CAKey = {
  id: number;
  role: "active" | "retiring";
  cert_pem: string;
  fingerprint: string;
  serial: string;
  not_before: string;
  not_after: string;
  created_at: string;
};

export type SSOConfig = {
  enabled: boolean;
  /** Waiting: set up, but the portal has not answered yet. */
  state: "off" | "waiting" | "active";
  /** Why it still waits; for an active one, that nothing answers there. */
  reason?: string;
  host: string;
  cookie_domain: string;
  session_ttl_sec: number;
  portal_port: number;
  /** Set here, not sent: Aegis on this server is from before 2.2. */
  older?: boolean;
};

/** PUT /sso answers with the portal app's .env lines (incl. its secret). */
export type SSOSetupResponse = SSOConfig & { env: string[] };

export type AegisGroup = {
  name: string;
  description: string;
  /** Every new user, or project, gets it unless told otherwise. */
  default_users: boolean;
  default_projects: boolean;
  user_count: number;
  project_count: number;
  created_at: string;
};

export type AegisGroupDetail = AegisGroup & {
  users: string[];
  projects: string[];
};

export type LogPolicy = {
  audit_ttl_days: number;
  audit_max_mb: number;
  log_ttl_days: number;
  log_max_size_mb: number;
  log_max_total_mb: number;
  caddy_access_logs: boolean;
};

export type AuditStats = {
  count: number;
  bytes: number;
  oldest?: string | null;
};

export type LogFileStats = {
  files: number;
  bytes: number;
};

export type LogPolicyResponse = {
  policy: LogPolicy;
  log_dir: string;
  audit_stats: AuditStats;
  daemon_logs: LogFileStats;
  caddy_logs: LogFileStats;
  audit_deleted?: number;
  files_removed?: number;
};

export type LogEvent = {
  ts: string;
  level: string;
  component: string;
  event: string;
  actor?: string;
  host?: string;
  method?: string;
  ip?: string;
  detail?: string;
};

/** "v2.2.0": a released daemon says it with the "v" of its tag, others without. */
export const versionLabel = (version: string) =>
  `v${version.replace(/^v/, "")}`;

export type StatusResponse = {
  version: string;
  domain: string;
  actor: string;
  caddy_reachable: boolean;
  /** Whether Caddy has what the database says, else why not and since when. */
  caddy_sync?: {
    state: "in_step" | "waiting";
    reason?: string;
    since?: string;
  };
  /** 0: the panel is not a project here. */
  panel_project_id: number;
  panel_domain: string;
  panel_auth_mode: "" | "public" | "protected";
  panel_group: string;
  sso: SSOConfig;
  ca_keys: CAKey[];
  counts: {
    users: number;
    groups: number;
    sudo_users: number;
    active_certs: number;
    active_tokens: number;
    active_sso_users: number;
    active_sessions: number;
    projects: number;
    protected_projects: number;
    public_projects: number;
    external_sites: number;
  };
};

export type UserMTLS = {
  user_id: number;
  ca_id: number;
  serial: string;
  fingerprint: string;
  cert_pem?: string;
  not_before: string;
  not_after: string;
  issued_at: string;
  last_used_at?: string | null;
};

export type UserToken = {
  user_id: number;
  prefix: string;
  expires_at?: string | null;
  issued_at: string;
  last_used_at?: string | null;
};

export type UserSSO = {
  user_id: number;
  updated_at: string;
  last_auth_at?: string | null;
};

export type SSOSession = {
  id: number;
  user_id: number;
  user_agent: string;
  ip: string;
  created_at: string;
  expires_at: string;
  last_seen_at: string;
};

export type AegisUser = {
  id: number;
  username: string;
  enabled: boolean;
  groups: string[];
  note: string;
  /** Goes up with every edit; send it back with one (`changedMeanwhile`). */
  version: number;
  mtls?: UserMTLS | null;
  token?: UserToken | null;
  sso?: UserSSO | null;
  active_sessions: number;
  created_at: string;
  updated_at: string;
};

export type IssuedMTLSResponse = {
  user: AegisUser;
  serial: string;
  fingerprint: string;
  not_before: string;
  not_after: string;
  cert_pem: string;
  key_pem: string;
  ca_pem: string;
  p12_base64: string;
  p12_password: string;
};

export type IssuedTokenResponse = {
  user: AegisUser;
  token: string;
  prefix: string;
  expires_at?: string | null;
};

/** Who may open a path; of several that fit, the first one counts. */
export type PathRule = {
  /** Like /admin/* or /healthz. */
  path: string;
  /** anyone: without signing in. */
  access: "groups" | "anyone";
  /** One of them is enough; none: nobody. */
  groups: string[];
};

export type AegisProject = {
  id: number;
  name: string;
  /** The names Caddy serves it at, in no order; none is fine. */
  domains: string[];
  /** Those that Caddy gets within a minute: their DNS records are new. */
  new_domains?: string[];
  /** Where the upstream is; "" is the machine Aegis runs on. */
  server: string;
  upstream: string;
  enabled: boolean;
  auth_mode: "public" | "protected";
  mtls_enabled: boolean;
  sso_enabled: boolean;
  token_enabled: boolean;
  groups: string[];
  groups_match: "any" | "all";
  /** Paths with their own access, in order. */
  rules: PathRule[];
  /** Everything no rule names: for `groups`, or for anyone. */
  rest_access: PathRule["access"];
  note: string;
  /** Goes up with every edit; send it back with one (`changedMeanwhile`). */
  version: number;
  created_at: string;
  updated_at: string;
  caddyfile_preview: string;
  env: string[];
  loopback_warning: boolean;
};

export type ExternalSite = {
  domain: string;
  upstreams: string[];
};

export type ProjectPayload = {
  name: string;
  domains: string[];
  server: string;
  upstream: string;
  enabled?: boolean;
  auth_mode: "public" | "protected";
  mtls_enabled: boolean;
  sso_enabled: boolean;
  token_enabled: boolean;
  groups: string[];
  groups_match: "any" | "all";
  rules: PathRule[];
  rest_access: PathRule["access"];
  note: string;
};

/** The fields to change; with `version`, refused (409) once it is another. */
export type ProjectPatch = Partial<ProjectPayload> & { version?: number };

/** A name that leads here, and where its DNS record leads. */
export type UsedName = {
  host: string;
  /** "" is the SSO portal, or with `ssh` the way to other servers. */
  project: string;
  ssh?: boolean;
  state: "ok" | "new" | "missing" | "wrong" | "failed" | "unknown" | "off";
  /** What to do about it. */
  detail?: string;
};

/** What the Cloudflare token of a domain can do. */
export type DomainToken = {
  /** pending: it works, but the domain does not use Cloudflare yet; unknown: no answer. */
  state: "ok" | "refused" | "readonly" | "pending" | "unknown";
  detail?: string;
  /** The domain at Cloudflare: this one, or the one above it. */
  zone?: string;
  expires_on?: string;
  checked_at: string;
};

export type DomainCertificate = {
  state: "ok" | "waiting" | "failed";
  /** Also with "ok", when something is still to come. */
  detail?: string;
  not_after?: string | null;
};

export type AegisDomain = {
  name: string;
  /** The one from the setup, which always stays. */
  primary: boolean;
  dns: "manual" | "cloudflare";
  /** Aegis makes the records of new projects and removes them again. */
  auto_dns: boolean;
  /** How Caddy gets certificates: through port 80, or through Cloudflare. */
  certificates: "port80" | "cloudflare";
  /** Only when they come through Cloudflare. */
  certificate?: DomainCertificate | null;
  /** Only with `cloudflare`, once it was checked. */
  cloudflare?: DomainToken;
  hosts: UsedName[];
};

/** One of this server's two addresses. */
export type ServerAddress = {
  /** auto: the one it finds by itself; set: `address`. */
  mode: "auto" | "set" | "off";
  address: string;
  /** What it found by itself, "" for none. */
  found: string;
  check: {
    /** here: it leads to this server; other: to another one. */
    state: "here" | "other" | "unconfirmed";
    detail: string;
  };
};
export type AddressFamily = "ipv4" | "ipv6";
export type Addresses = Record<AddressFamily, ServerAddress>;
export type AddressesChange = Partial<
  Record<AddressFamily, Pick<ServerAddress, "mode" | "address">>
>;

export type DomainsResponse = {
  /** Not from a daemon older than this panel. */
  addresses?: Addresses;
  domains: AegisDomain[];
  /** Names under none of the domains. */
  other_hosts: UsedName[];
  server_ips: string[];
};

/** A DNS record as Cloudflare has it. */
export type DnsRecord = {
  type: string;
  name: string;
  content: string;
  priority?: number;
  proxied: boolean;
  /** Seconds; 1: Cloudflare chooses. */
  ttl: number;
  comment?: string;
  by_aegis: boolean;
};

export type DomainDetail = {
  domain: AegisDomain;
  /** All of them; none without a token that works. */
  records: DnsRecord[];
  records_error: string;
  server_ips: string[];
};

export type AegisServer = {
  name: string;
  /** Waiting: its command was not run yet; expired: not in time. */
  state: "connected" | "offline" | "waiting" | "expired";
  version: string;
  last_seen?: string;
  join_expires?: string;
  /** Where its SSH server is, as seen from there; "" closes the way. */
  ssh?: string;
  projects: { name: string; upstream: string; error?: string }[];
};

/** One port for SSH to all servers: each is `<server>.<host>` behind it. */
export type SshGate = {
  enabled: boolean;
  port: number;
  host: string;
  /** Of its host key, as a client shows it at the first visit. */
  fingerprint: string;
  error: string;
};

export type ServersResponse = {
  tunnel: {
    enabled: boolean;
    running: boolean;
    port: number;
    endpoint: string;
    error: string;
    /** Missing: Aegis on this server is from before it. */
    ssh?: SshGate;
  };
  servers: AegisServer[];
};

/** The command that joins a server; it works once, for an hour. */
export type JoinCommand = { name: string; command: string; expires: string };

export type AuditEntry = {
  id: number;
  timestamp: string;
  actor: string;
  action: string;
  target_type: string;
  target_id: string;
  details_json?: string;
};

/** What to say where a daemon from before this panel cannot do something. */
export const OLDER_SERVER =
  "Aegis on this server is older than this panel, so nothing was changed. Run the installer on the server again, then try again";

/** An older daemon has no `state`; there a portal that is set up is active. */
const withState = <T extends SSOConfig>(sso: T): T =>
  sso.state
    ? sso
    : { ...sso, state: sso.enabled ? "active" : "off", older: true };

/**
 * A daemon from before 2.3 knows one domain per project and no servers; one
 * from before path rules knows only the paths for anyone.
 */
const withDomains = <T extends AegisProject>(
  p: T & { domain?: string; public_paths?: string[] },
): T => ({
  ...p,
  domains: p.domains ?? (p.domain ? [p.domain] : []),
  server: p.server ?? "",
  rules:
    p.rules ??
    (p.public_paths ?? []).map((path) => ({
      path,
      access: "anyone",
      groups: [],
    })),
  rest_access: p.rest_access ?? "groups",
});

/** Such a daemon also leaves the rules out of a save, without a word. */
function knowsRules<T extends { project: AegisProject }>(
  res: T,
  sent: ProjectPatch,
): T {
  if (sent.rules?.length && !res.project.rules)
    throw new ApiError(
      426,
      "Saved, but without the access by path: Aegis on this server is older than this panel. Run the installer on the server again, then set the paths again",
    );
  return res;
}

const withProject = <T extends { project: AegisProject }>(res: T): T => ({
  ...res,
  project: withDomains(res.project),
});

export function createAegisApi(fetchFn: Fetcher) {
  return {
    status: async () => {
      const status = await fetchFn<StatusResponse>("/status");
      return { ...status, sso: withState(status.sso) };
    },
    caList: () => fetchFn<{ ca_keys: CAKey[] }>("/ca"),
    caRotate: (mode: "grace" | "finish" | "immediate", caDays?: number) =>
      fetchFn<{ mode: string; ca_keys: CAKey[] }>("/ca/rotate", {
        method: "POST",
        body: JSON.stringify({ mode, ca_days: caDays ?? 0 }),
      }),

    ssoGet: async (init?: RequestOptions) =>
      withState(await fetchFn<SSOConfig>("/sso", init)),
    /** Also the portal's .env, with its secret; none while it is off. */
    ssoGetEnv: () =>
      fetchFn<SSOConfig & { env?: string[] }>("/sso?reveal_secret=1"),
    /** What is left out stays as it is; only with a host is it turned on. */
    ssoSet: (body: {
      host?: string;
      session_ttl_sec?: number;
      portal_port?: number;
      /** Use the portal at once, without waiting for it to answer. */
      activate?: boolean;
    }) =>
      fetchFn<SSOSetupResponse>("/sso", {
        method: "PUT",
        body: JSON.stringify(body),
      }),
    ssoDisable: async () =>
      withState(await fetchFn<SSOConfig>("/sso", { method: "DELETE" })),

    projectsList: async () => {
      const res = await fetchFn<{
        managed: AegisProject[];
        external: ExternalSite[];
      }>("/projects");
      return { ...res, managed: res.managed.map(withDomains) };
    },
    projectGet: async (id: string | number, revealSecret = false) =>
      withProject(
        await fetchFn<{ project: AegisProject }>(
          `/projects/${segment(String(id))}${revealSecret ? "?reveal_secret=1" : ""}`,
        ),
      ),
    projectCreate: async (body: ProjectPayload) =>
      withProject(
        knowsRules(
          await fetchFn<{ project: AegisProject }>("/projects", {
            method: "POST",
            body: JSON.stringify(body),
          }),
          body,
        ),
      ),
    /** Changes only the fields it names. */
    projectUpdate: async (id: string | number, body: ProjectPatch) =>
      withProject(
        knowsRules(
          await fetchFn<{ project: AegisProject; notice?: string }>(
            `/projects/${segment(String(id))}`,
            {
              method: "PUT",
              body: JSON.stringify(body),
            },
          ),
          body,
        ),
      ),
    projectDelete: (id: string | number) =>
      fetchFn<void>(`/projects/${segment(String(id))}`, {
        method: "DELETE",
      }),
    /** `id`: the project that is edited. */
    projectPreview: (body: ProjectPayload & { id?: number }) =>
      fetchFn<{
        caddyfile_preview: string;
        env: string[];
        loopback_warning: boolean;
      }>("/projects/preview", {
        method: "POST",
        body: JSON.stringify(body),
      }),

    /** Slow with `check`: the daemon asks the DNS about every name. */
    /** `true` looks at the DNS again first; `"names"` never waits for it. */
    domainsList: (check: boolean | "names" = false) =>
      fetchFn<DomainsResponse>(
        `/domains${check === "names" ? "?check=0" : check ? "?check=1" : ""}`,
      ),
    /** One domain with its DNS records; `check` looks at everything again. */
    domainGet: (name: string, check = false) =>
      fetchFn<DomainDetail>(
        `/domains/${segment(name)}${check ? "?check=1" : ""}`,
      ),
    /** Adds a domain, or changes who makes its DNS records. */
    domainSet: (
      name: string,
      /** Without a token, the one that is there stays. */
      body: {
        dns: AegisDomain["dns"];
        token?: string;
        /** Refused when the domain is there already. */
        new?: boolean;
        auto_dns?: boolean;
        certificates?: AegisDomain["certificates"];
      },
    ) =>
      fetchFn<DomainsResponse>(`/domains/${segment(name)}`, {
        method: "PUT",
        body: JSON.stringify(body),
      }),
    /** The warning: records that Aegis made may still be at Cloudflare. */
    domainDelete: (name: string) =>
      fetchFn<{ warning: string } | undefined>(`/domains/${segment(name)}`, {
        method: "DELETE",
      }),

    /** `known`: what Aegis knows already, without a new look. */
    addressesGet: (known = false) =>
      fetchFn<Addresses>(`/addresses${known ? "?check=0" : ""}`),
    /** The family that is left out stays as it is. */
    addressesSet: (body: AddressesChange) =>
      fetchFn<Addresses>("/addresses", {
        method: "PUT",
        body: JSON.stringify(body),
      }),

    serversList: () => fetchFn<ServersResponse>("/servers"),
    serverAdd: (name: string) =>
      fetchFn<JoinCommand>("/servers", {
        method: "POST",
        body: JSON.stringify({ name }),
      }),
    /** A new command for a known server; it stays connected until it is run. */
    serverToken: (name: string) =>
      fetchFn<JoinCommand>(`/servers/${segment(name)}/token`, {
        method: "POST",
      }),
    /** "" closes the way. */
    serverSsh: (name: string, ssh: string) =>
      fetchFn<ServersResponse>(`/servers/${segment(name)}`, {
        method: "PATCH",
        body: JSON.stringify({ ssh }),
      }),
    serverDelete: (name: string) =>
      fetchFn<void>(`/servers/${segment(name)}`, { method: "DELETE" }),

    usersList: () => fetchFn<{ users: AegisUser[] }>("/users"),
    userGet: (username: string) =>
      fetchFn<{ user: AegisUser; sessions: SSOSession[] }>(
        `/users/${segment(username)}`,
      ),
    userCreate: (body: {
      username: string;
      /** Exactly these; left out: the groups every new user gets. */
      groups: string[];
      enabled?: boolean;
      note?: string;
    }) =>
      fetchFn<{ user: AegisUser }>("/users", {
        method: "POST",
        body: JSON.stringify(body),
      }),
    /** Changes only the fields it names. */
    userUpdate: (
      username: string,
      body: {
        groups?: string[];
        enabled?: boolean;
        note?: string;
        version?: number;
      },
    ) =>
      fetchFn<{ user: AegisUser }>(`/users/${segment(username)}`, {
        method: "PUT",
        body: JSON.stringify(body),
      }),
    userDelete: (username: string) =>
      fetchFn<void>(`/users/${segment(username)}`, { method: "DELETE" }),

    userMTLSIssue: (
      username: string,
      opts: { days?: number; passwordless?: boolean },
    ) =>
      fetchFn<IssuedMTLSResponse>(`/users/${segment(username)}/mtls`, {
        method: "POST",
        body: JSON.stringify(opts),
      }),
    userMTLSRotate: (
      username: string,
      opts: { days?: number; passwordless?: boolean },
    ) =>
      fetchFn<IssuedMTLSResponse>(`/users/${segment(username)}/mtls/rotate`, {
        method: "POST",
        body: JSON.stringify(opts),
      }),
    userMTLSRevoke: (username: string) =>
      fetchFn<void>(`/users/${segment(username)}/mtls`, { method: "DELETE" }),

    userTokenIssue: (
      username: string,
      opts: { custom_token?: string; expires_days?: number },
    ) =>
      fetchFn<IssuedTokenResponse>(`/users/${segment(username)}/token`, {
        method: "POST",
        body: JSON.stringify(opts),
      }),
    userTokenRotate: (
      username: string,
      opts: { custom_token?: string; expires_days?: number },
    ) =>
      fetchFn<IssuedTokenResponse>(`/users/${segment(username)}/token/rotate`, {
        method: "POST",
        body: JSON.stringify(opts),
      }),
    userTokenRevoke: (username: string) =>
      fetchFn<void>(`/users/${segment(username)}/token`, { method: "DELETE" }),

    userSSOSetPassword: (username: string, password: string) =>
      fetchFn<{ user: AegisUser }>(`/users/${segment(username)}/sso`, {
        method: "PUT",
        body: JSON.stringify({ password }),
      }),
    userSSODisable: (username: string) =>
      fetchFn<void>(`/users/${segment(username)}/sso`, { method: "DELETE" }),
    userSessionsRevoke: (username: string) =>
      fetchFn<{ revoked: number }>(`/users/${segment(username)}/sessions`, {
        method: "DELETE",
      }),

    groupsList: () => fetchFn<{ groups: AegisGroup[] }>("/groups"),
    groupGet: (name: string) =>
      fetchFn<{ group: AegisGroupDetail }>(`/groups/${segment(name)}`),
    groupCreate: (body: {
      name: string;
      description?: string;
      default_users?: boolean;
      default_projects?: boolean;
    }) =>
      fetchFn<{ group: AegisGroup }>("/groups", {
        method: "POST",
        body: JSON.stringify(body),
      }),
    /** Changes only the fields it names. */
    groupUpdate: (
      name: string,
      body: {
        description?: string;
        default_users?: boolean;
        default_projects?: boolean;
      },
    ) =>
      fetchFn<{ group: AegisGroup }>(`/groups/${segment(name)}`, {
        method: "PUT",
        body: JSON.stringify(body),
      }),
    groupDelete: (name: string, force = false) =>
      fetchFn<void>(`/groups/${segment(name)}${force ? "?force=1" : ""}`, {
        method: "DELETE",
      }),

    auditList: (opts?: {
      /** One target only, "user:alice". */
      of?: string;
      limit?: number;
      before?: number;
    }) => {
      const [type, ...id] = (opts?.of ?? "").split(":");
      return fetchFn<{ entries: AuditEntry[] }>(
        `/audit${query({
          target_type: type || undefined,
          target_id: id.join(":") || undefined,
          limit: opts?.limit ?? 100,
          before: opts?.before,
        })}`,
      );
    },

    logsPolicyGet: () => fetchFn<LogPolicyResponse>("/logs/policy"),
    logsPolicyUpdate: (body: Partial<LogPolicy>) =>
      fetchFn<LogPolicyResponse>("/logs/policy", {
        method: "PUT",
        body: JSON.stringify(body),
      }),
    logsPrune: () =>
      fetchFn<LogPolicyResponse>("/logs/prune", { method: "POST" }),
    logsEvents: (opts?: { limit?: number }) =>
      fetchFn<{ events: LogEvent[] }>(
        `/logs/events${query({ limit: opts?.limit ?? 100 })}`,
      ),
  };
}

/**
 * An edit that named the `version` it started from was refused because
 * somebody else had changed the thing: `fresh`, read again after the refusal,
 * is newer. Any other 409 (a domain that is taken) is not that.
 */
export function changedMeanwhile(
  error: unknown,
  version: number,
  fresh: { version: number } | null,
): boolean {
  return (
    error instanceof ApiError &&
    error.status === 409 &&
    fresh !== null &&
    fresh.version !== version
  );
}

const waitingListeners = new Set<() => void>();

/** Called when a change was saved but Caddy could not be reached for it yet. */
export function onCaddyWaiting(listener: () => void): () => void {
  waitingListeners.add(listener);
  return () => {
    waitingListeners.delete(listener);
  };
}

/** The kit's `request`, which also looks at the daemon's own header. */
async function browserRequest<T>(
  path: string,
  options?: RequestOptions,
): Promise<T> {
  const response = await requestRaw(path, options);
  if (response.headers.get("X-Aegis-Caddy") === "waiting") {
    for (const listener of waitingListeners) listener();
  }
  const text = await response.text();
  try {
    return (text ? JSON.parse(text) : undefined) as T;
  } catch {
    throw new ApiError(
      response.status,
      "The server sent an answer that the panel cannot read.",
    );
  }
}

export const aegisApi = createAegisApi(browserRequest);
