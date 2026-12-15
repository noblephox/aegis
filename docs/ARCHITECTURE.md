# Architecture

## 1. Overview

Aegis provides **offline, scope-isolated mutual TLS (mTLS) authentication and group-based authorization** with zero external identity providers, zero databases, and zero CA private keys on servers.

The system has two components:

| Component | Language | Where it runs | Responsibility |
|---|---|---|---|
| **`aegis`** | Rust | Operator's workstation (offline) | Owns encrypted scope vaults and Root CA private keys; issues user certificates with embedded groups; revokes certificates; exports public verification bundles (`ca.pem` + signed `crl.pem`). |
| **`caddy-aegis`** | Go (Caddy v2 module + prebuilt binary) | Edge / reverse-proxy server(s) | Terminates TLS with client certificate verification against a scope's `ca.pem`, hot-reloads `crl.pem` to reject revoked certificates immediately, enforces group policies per site or route, and forwards verified identity headers upstream. |

---

## 2. Core Model: "The Installed Caddy Is the Scope"

A **scope** is a completely self-contained trust domain corresponding to one Caddy deployment (or cluster sharing one trust root), such as `prod`, `staging`, or `homelab`.

- Each scope has its **own independent Root CA keypair** generated and owned exclusively by `aegis`.
- Each scope is stored as a **single encrypted vault file** (`<scope>.aegis`) encrypted with its own user-chosen passphrase.
- Only the **scope name** (the filename) is visible in plaintext on disk. All CA keys, issued certificates, usernames, groups, serials, and revocation records live inside the AEAD ciphertext.
- A Caddy instance is configured for one scope by installing two public files exported from `aegis`:
  - `ca.pem` — the scope's Root CA public certificate.
  - `crl.pem` — the scope's signed X.509 v2 Certificate Revocation List.

```
┌──────────────────────────────────────────────┐
│ Operator Workstation (Offline)               │
│                                              │
│  ~/.aegis/scopes/                            │
│    ├── prod.aegis      (encrypted vault)     │
│    └── staging.aegis   (encrypted vault)     │
│                                              │
│  aegis CLI (Rust)                            │
│    • owns Root CA private keys               │
│    • issues client certs (user + groups)     │
│    • revokes certs & signs CRLs              │
└──────────┬────────────────────────┬──────────┘
           │                        │
   aegis export               aegis new -o ...
   (ca.pem + crl.pem)         (user.p12 / .crt + .key)
   PUBLIC ONLY                      │
           │                        ▼
           │               ┌──────────────────┐
           │               │ Client Device    │
           │               │ (Browser / curl) │
           │               └────────┬─────────┘
           │                        │ HTTPS + mTLS
           ▼                        ▼
┌──────────────────────────────────────────────┐
│ Edge Server — Scope: `prod`                  │
│                                              │
│  /etc/aegis/ca.pem  (public CA cert)         │
│  /etc/aegis/crl.pem (signed CRL, watched)    │
│                                              │
│  caddy-aegis (Go binary from GitHub Release) │
│    1. TLS handshake: verifies client cert    │
│       chain against ca.pem                   │
│    2. HTTP middleware:                       │
│       • checks cert serial against crl.pem   │
│       • checks aegisScope == "prod"          │
│       • checks aegisGroups against policy    │
│       • sets X-Aegis-* headers               │
│    3. Forwards request to upstream service   │
└──────────────────────────────────────────────┘
```

---

## 3. Trust Boundaries & Ownership

1. **Root CA Private Keys (`aegis` only)**
   - Generated inside `aegis`, stored only inside `<scope>.aegis` ciphertext, never exported.
   - Even full root compromise of a Caddy server yields only `ca.pem` (public) and `crl.pem` (public) — an attacker **cannot** mint certificates, alter groups, or issue valid CRLs.
2. **Client Private Keys (client device only)**
   - Generated transiently during `aegis new` and written directly to `-o <output_dir>` (with `0600` permissions on raw keys and optional PKCS#12 passphrase protection).
   - **Not stored in the scope vault.** The vault stores only the signed public certificate and metadata so it can list, inspect, and revoke by serial. Lost devices are handled by revoking the lost cert and issuing a new one.
3. **Server TLS Certificates (Caddy / ACME)**
   - Caddy continues to manage server-side HTTPS certificates normally (e.g., Let's Encrypt via ACME for public domains, or internal TLS for private networks).
   - Server authentication (client verifies Caddy) and client authentication (Caddy verifies client via Aegis) are orthogonal layers of the TLS handshake.
4. **Cross-Scope Isolation**
   - A client certificate issued under scope `staging` cannot authenticate against a Caddy instance configured for scope `prod`:
     - Cryptographically: `prod`'s `ca.pem` will reject `staging`'s signature.
     - Explicitly: `caddy-aegis` also verifies the certificate's `aegisScope` X.509 extension matches Caddy's configured `scope`.

---

## 4. End-to-End Workflows

### 4.1 Bootstrap a Scope & Caddy Server
1. Operator creates the scope locally: `aegis scope init prod` (prompts for passphrase twice).
2. Operator exports Caddy's public trust bundle: `aegis export --scope prod -o ./bundle --caddy-snippet`.
3. Operator installs the prebuilt `caddy` binary from GitHub Releases onto the server.
4. Operator copies `ca.pem` and `crl.pem` to `/etc/aegis/` on the server and configures `/etc/caddy/Caddyfile`.

### 4.2 Onboard a User
1. Operator runs `aegis new --scope prod --username alice --groups admin,ops -o ./alice-bundle`.
2. `aegis` prompts for `prod`'s passphrase, issues an ECDSA P-256 client certificate embedding `username=alice`, `scope=prod`, `groups=[admin, ops]`, saves the cert record to `prod.aegis`, and writes `./alice-bundle/alice.p12` (plus optional PEM files).
3. User imports `alice.p12` into their browser/OS keychain (macOS Keychain, Windows Cert Store, Firefox, iOS/Android) or passes `--cert`/`--key` to `curl`.
4. User visits `https://grafana.example.com`; browser presents `alice`'s certificate; Caddy validates the chain, checks the CRL, checks `admin` or `ops` membership, and proxies the request with `X-Aegis-User: alice` and `X-Aegis-Groups: admin,ops`.

### 4.3 Change a User's Groups
Because X.509 certificates are immutable once signed, changing a user's groups is an explicit reissue + revoke:
1. Issue a new certificate with the updated group list: `aegis new --scope prod --username alice --groups ops -o ./alice-new`.
2. Revoke the old certificate serial (reason `superseded` or `affiliation-changed`): `aegis revoke --scope prod <old-serial> -o ./bundle`.
3. Deploy the updated `crl.pem` to `/etc/aegis/crl.pem` on Caddy.

*(A convenience command `aegis rotate` or `aegis reissue` can automate steps 1–2 in a future release, keeping the underlying model identical.)*

### 4.4 Revoke Access (Immediate Cutoff)
1. Operator runs `aegis revoke --scope prod <serial>` (or `--username alice`) with `-o ./bundle`.
2. Operator copies the new `crl.pem` to `/etc/aegis/crl.pem` (atomic replace via `mv`).
3. Within `reload_interval` (default `5s`) — or immediately on `caddy reload` — `caddy-aegis` verifies the CRL signature against `ca.pem` and swaps the in-memory revocation set.
4. Because `caddy-aegis` checks the CRL inside the **HTTP handler** on every request (not only during TLS handshake), even **already-open HTTP/2 and HTTP/3 keep-alive connections** using the revoked certificate are cut off immediately with `403 Forbidden`.

---

## 5. Threat Model Summary

| Threat | Mitigation |
|---|---|
| Stolen laptop with `~/.aegis/` | Every scope vault is encrypted with Argon2id (64 MiB) + XChaCha20-Poly1305. Only scope names are plaintext. No cached passphrases or plaintext key files on disk. |
| Tampered or renamed `.aegis` file | AEAD authentication tag covers the entire vault payload; `version`, `scope_name`, and KDF parameters are bound via Associated Data (AAD). Renaming `staging.aegis` → `prod.aegis` fails decryption. |
| Compromised Caddy server | Server only holds public `ca.pem` and signed `crl.pem`. Attacker cannot sign new certificates or forge CRLs. |
| Stolen client `.p12` / `.key` | `.p12` is passphrase-protected by default; client certs have short default lifetimes (90 days); operator revokes via `aegis revoke` and updates `crl.pem` for immediate cutoff across active connections. |
| Header spoofing (`X-Aegis-User`) | `caddy-aegis` unconditionally strips all incoming `X-Aegis-*` request headers before setting verified values from the TLS peer certificate. |
| Certificate from another scope or WebPKI CA | TLS `trust_pool` trusts only the scope's `ca.pem` (never system roots); middleware also asserts `aegisScope` extension matches the configured scope and `CA:FALSE` + `ExtKeyUsageClientAuth`. |
| Corrupted or forged `crl.pem` | `caddy-aegis` validates the CRL signature against `ca.pem` and requires a monotonic `crlNumber` before swapping the active CRL in memory; invalid CRL files are rejected and logged while preserving the last valid CRL. |
| Passphrase leakage via shell history / `ps` | `aegis` never accepts a literal `--passphrase <value>` CLI argument; passphrases are read from TTY (no echo), `--passphrase-fd`, or `--passphrase-file`. |
