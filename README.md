# Aegis

**Aegis** is a minimal, zero-trust mTLS identity and access control toolkit built from two components:

1. **`aegis` (Rust CLI)** — A local, offline-first Certificate Authority (CA). It manages isolated, passphrase-encrypted **scopes**, issues X.509 client certificates with embedded group memberships, revokes compromised certificates, and exports public verification bundles (`ca.pem` + signed `crl.pem`).
2. **`caddy-aegis` (Custom Caddy build in Go)** — A prebuilt Caddy binary distributed via GitHub Releases with a native `aegis` module that enforces mTLS authentication, hot-reloads revocations, and authorizes requests by certificate group membership using one-line Caddyfile snippets.

## Core Principles

- **Simplicity** — One encrypted file per scope. One CLI command to issue a user cert. One `import aegis` line in a Caddyfile to guard a service.
- **Security** — Each scope is encrypted at rest with Argon2id + XChaCha20-Poly1305. Root CA private keys never leave `aegis`; Caddy servers only hold public verification material (`ca.pem` and signed `crl.pem`).
- **Scopeability** — Every Caddy deployment is its own isolated trust scope with its own Root CA. Compromising one server or scope cannot forge identities in any other scope.

## Quick Preview

```sh
# 1. Initialize a new encrypted scope (prompts for scope passphrase)
aegis scope init prod

# 2. Export the public bundle Caddy needs to verify clients (ca.pem + crl.pem)
aegis export --scope prod -o ./caddy-bundle

# 3. Issue a client certificate with group memberships
aegis new --scope prod --username alice --groups admin,ops -o ./alice-cert

# 4. Revoke a certificate and export an updated CRL
aegis revoke --scope prod <serial> -o ./caddy-bundle
```

In Caddy (`Caddyfile`):

```caddyfile
{
    aegis {
        scope prod
        ca_cert /etc/aegis/ca.pem
        crl /etc/aegis/crl.pem
    }
}

(aegis) {
    tls {
        client_auth {
            mode require_and_verify
            trust_pool aegis
        }
    }
    aegis {args[:]}
}

# Allow any valid certificate in the `prod` scope
portal.example.com {
    import aegis
    reverse_proxy localhost:8080
}

# Restrict to certificates carrying the `admin` or `ops` group
grafana.example.com {
    import aegis admin ops
    reverse_proxy localhost:3000
}
```

## Implementation Docs

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — System architecture, trust boundaries, end-to-end workflows, and threat model.
- [docs/STORAGE_AND_CRYPTO.md](docs/STORAGE_AND_CRYPTO.md) — Encrypted scope vault format, KDF/AEAD primitives, X.509 certificate profile, custom OIDs, CRLs, and PKCS#12 output.
- [docs/CLI_SPEC.md](docs/CLI_SPEC.md) — Complete `aegis` CLI command reference, flags, interactive UX, output formats, and mock CLI specification.
- [docs/CADDY_MODULE.md](docs/CADDY_MODULE.md) — `caddy-aegis` Go module design, TLS trust pool, HTTP authorization middleware, Caddyfile syntax, headers, and CRL hot-reload.
- [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) — GitHub Releases packaging, server installation, systemd setup, and operational runbook.
- [docs/PANEL_PLAN.md](docs/PANEL_PLAN.md) — Optional Aegis Panel addon architecture (Ashy UI + Go backend + composable mTLS / HTTP Basic / Token auth).
- [docs/PANEL_INSTALL.md](docs/PANEL_INSTALL.md) — Installing the optional Aegis Panel addon in `/opt/aegis-panel` with Docker Compose.

## Installation

Install prebuilt binaries (with SHA-256 verification) from GitHub Releases:

```sh
# Install custom caddy-aegis binary on a server
curl --proto '=https' --tlsv1.2 -fsSL https://raw.githubusercontent.com/noblephox/aegis/main/scripts/install-caddy.sh | sudo sh

# Install aegis CLI locally
curl --proto '=https' --tlsv1.2 -fsSL https://raw.githubusercontent.com/noblephox/aegis/main/scripts/install-aegis.sh | sh
```

## Roadmap

1. **Phase 1 — Design & Specs** *(done)*: Architecture, crypto/storage format, CLI spec, Caddy module spec, and deployment guide.
2. **Phase 2 — Interactive Mock CLI** *(done)*: Polished terminal UX prototype of `aegis` in `cli/` for hands-on workflow testing.
3. **Phase 3 — Rust CA Backend & CLI** *(done)*: Full cryptographic vault (Argon2id + XChaCha20-Poly1305), ECDSA P-256 X.509/CRL/PKCS#12 engine, and OpenSSL-verified integration tests.
4. **Phase 4 — Caddy Module & Releases** *(done)*: `caddy-aegis` Go module (`aegis`, `tls.ca_pool.source.aegis`, `http.handlers.aegis` incl. `mode optional`), cross-language mTLS & CRL hot-reload tests, installer scripts, and GitHub Releases pipeline (Linux musl + macOS CLI & Caddy binaries).
5. **Phase 5 — Optional Aegis Panel Addon** *(done)*: Self-hosted Ashy v2 frontend + Go/SQLite backend in `/opt/aegis-panel` managing Caddy sites, Users (HTTP Basic Auth), and Tokens (`Bearer` / `Aegis-Token`), shipped as multi-arch GHCR images.

## License

MIT — see [LICENSE](LICENSE).
