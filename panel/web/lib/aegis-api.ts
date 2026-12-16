import { request, segment, type Fetcher } from "@/lib/api"

export type ManagedProject = {
  id: string
  name: string
  domain: string
  upstream: string
  enabled: boolean
  auth_mode: "public" | "protected"
  mtls_enabled: boolean
  mtls_groups: string[]
  mtls_match: "any" | "all"
  users_enabled: boolean
  tokens_enabled: boolean
  user_ids: string[]
  token_ids: string[]
  note: string
  created_at: string
  updated_at: string
}

export type ExternalSite = {
  domain: string
  upstreams: string[]
  has_aegis: boolean
}

export type PanelSiteInfo = {
  domain: string
  upstream: string
  groups: string[]
}

export type UserRecord = {
  id: string
  name: string
  login: string
  has_secret: boolean
  enabled: boolean
  note: string
  project_count: number
  last_auth_at: string | null
  created_at: string
  updated_at: string
}

export type TokenRecord = {
  id: string
  name: string
  prefix: string
  has_secret: boolean
  enabled: boolean
  expires_at: string | null
  note: string
  project_count: number
  last_used_at: string | null
  created_at: string
  updated_at: string
}

export type OverviewResponse = {
  domain: string
  panel_domain: string
  panel_groups: string[]
  caddy_reachable: boolean
  scope: string
  counts: {
    total_sites: number
    managed_projects: number
    external_sites: number
    protected_projects: number
    public_projects: number
    users_total: number
    users_active: number
    tokens_total: number
    tokens_active: number
  }
}

export type ProjectsListResponse = {
  domain: string
  panel: PanelSiteInfo
  managed: ManagedProject[]
  external: ExternalSite[]
  caddy_reachable: boolean
}

export type ProjectDetailResponse = {
  project: ManagedProject
  caddyfile_preview: string
}

export type ProjectInput = {
  id?: string
  name: string
  domain: string
  upstream: string
  enabled: boolean
  auth_mode: "public" | "protected"
  mtls_enabled: boolean
  mtls_groups: string[]
  mtls_match: "any" | "all"
  users_enabled: boolean
  tokens_enabled: boolean
  user_ids: string[]
  token_ids: string[]
  note: string
}

export type CreateUserInput = {
  name: string
  login: string
  password: string
  enabled: boolean
  note: string
}

export type UpdateUserInput = {
  name: string
  login: string
  password?: string
  enabled: boolean
  note: string
}

export type CreateTokenInput = {
  name: string
  custom_token?: string
  expires_at?: string | null
  note: string
}

export type UpdateTokenInput = {
  name: string
  enabled: boolean
  expires_at?: string | null
  note: string
}

export function createAegisApi(fetcher: Fetcher) {
  return {
    overview: () => fetcher<OverviewResponse>("/overview"),
    reloadCaddy: () =>
      fetcher<{ ok: boolean }>("/caddy/reload", { method: "POST" }),

    projects: () => fetcher<ProjectsListResponse>("/projects"),
    project: (id: string) =>
      fetcher<ProjectDetailResponse>(`/projects/${segment(id)}`),
    previewProject: (input: ProjectInput) =>
      fetcher<{ caddyfile: string }>("/projects/preview", {
        method: "POST",
        body: JSON.stringify(input),
      }),
    createProject: (input: ProjectInput) =>
      fetcher<ProjectDetailResponse>("/projects", {
        method: "POST",
        body: JSON.stringify(input),
      }),
    updateProject: (id: string, input: ProjectInput) =>
      fetcher<ProjectDetailResponse>(`/projects/${segment(id)}`, {
        method: "PUT",
        body: JSON.stringify(input),
      }),
    deleteProject: (id: string) =>
      fetcher<void>(`/projects/${segment(id)}`, { method: "DELETE" }),

    users: () => fetcher<{ users: UserRecord[] }>("/users"),
    user: (id: string) =>
      fetcher<{ user: UserRecord }>(`/users/${segment(id)}`),
    revealUserSecret: (id: string) =>
      fetcher<{ secret: string }>(`/users/${segment(id)}/secret`, {
        method: "POST",
      }),
    createUser: (input: CreateUserInput) =>
      fetcher<{ user: UserRecord }>("/users", {
        method: "POST",
        body: JSON.stringify(input),
      }),
    updateUser: (id: string, input: UpdateUserInput) =>
      fetcher<{ user: UserRecord }>(`/users/${segment(id)}`, {
        method: "PUT",
        body: JSON.stringify(input),
      }),
    deleteUser: (id: string) =>
      fetcher<void>(`/users/${segment(id)}`, { method: "DELETE" }),

    tokens: () => fetcher<{ tokens: TokenRecord[] }>("/tokens"),
    token: (id: string) =>
      fetcher<{ token: TokenRecord }>(`/tokens/${segment(id)}`),
    revealTokenSecret: (id: string) =>
      fetcher<{ secret: string }>(`/tokens/${segment(id)}/secret`, {
        method: "POST",
      }),
    createToken: (input: CreateTokenInput) =>
      fetcher<{ token: TokenRecord; secret: string }>("/tokens", {
        method: "POST",
        body: JSON.stringify(input),
      }),
    updateToken: (id: string, input: UpdateTokenInput) =>
      fetcher<{ token: TokenRecord }>(`/tokens/${segment(id)}`, {
        method: "PUT",
        body: JSON.stringify(input),
      }),
    deleteToken: (id: string) =>
      fetcher<void>(`/tokens/${segment(id)}`, { method: "DELETE" }),
  }
}

export const aegisApi = createAegisApi(request)
