# `aegis` CLI Specification

This document specifies the command tree, flags, interactive prompts, output formatting, exit codes, and Phase 2 mock CLI behavior for `aegis`.

---

## 1. Design Goals

- **Zero-surprise UX**: Common operations are top-level (`aegis new`, `aegis list`, `aegis revoke`, `aegis export`, `aegis inspect`); scope lifecycle lives under `aegis scope <subcommand>`.
- **Prompt on demand**: Every scope operation prompts interactively for that scope's passphrase with echo disabled. Only `aegis list` (without `--scope`), `aegis scope list`, and `aegis inspect <cert-file>` work without a passphrase.
- **Human-first + scriptable**: Rich, cleanly aligned terminal UI by default (respecting `NO_COLOR` and `--no-color`), plus `--json` for machine-readable output on every command.
- **Safe by default**: Refuses to overwrite existing output files unless `--force` is passed; never accepts a literal passphrase as a CLI flag.

---

## 2. Global Flags

| Flag | Env Var | Default | Description |
|---|---|---|---|
| `--home <dir>` | `AEGIS_HOME` | `~/.aegis` | Vault root directory. |
| `--json` | — | `false` | Emit structured JSON to stdout (prompts still go to stderr/TTY). |
| `--no-color` | `NO_COLOR` | `false` | Disable ANSI colors and icons. |
| `--passphrase-file <path>` | — | — | Read scope passphrase from first line of file (mode `0600` recommended). |
| `--passphrase-fd <fd>` | — | — | Read scope passphrase from an open file descriptor (for scripts/CI). |
| `-q, --quiet` | — | `false` | Suppress decorative output; emit only essential identifiers/paths. |

> **Security rule:** There is intentionally **no** `--passphrase <value>` flag so passphrases never appear in shell history or process tables (`ps`).

---

## 3. Command Reference

### 3.1 `aegis scope` — Scope Lifecycle

#### `aegis scope init <scope>`
Creates a new encrypted scope and generates its ECDSA P-256 Root CA.

```
aegis scope init <scope> [OPTIONS]

Options:
  --ca-days <days>          Root CA validity in days [default: 3650]
  --default-ttl <days>      Default client cert lifetime in days [default: 90]
  --crl-days <days>         Default CRL nextUpdate window in days [default: 365]
```

**Flow:**
1. Validates `<scope>` (`^[a-z0-9][a-z0-9._-]{0,62}$`) and checks it does not already exist.
2. Prompts twice: `Passphrase for scope "<scope>":` and `Confirm passphrase:`.
3. Generates Scope Root CA, encrypts `<scope>.aegis`, prints summary card (scope name, CA fingerprint, expiry, vault path).

#### `aegis scope list`
Lists all scope names on disk. **No passphrase prompted.**

```
$ aegis scope list
SCOPES (2)
  prod
  staging

Run `aegis list --scope <name>` to inspect certificates inside a scope.
```

#### `aegis scope info --scope <scope>`
Prompts for passphrase and prints CA details (subject, serial, SHA-256 fingerprint, validity), certificate counts (`active`, `revoked`, `expired`), and current CRL number.

#### `aegis scope export --scope <scope> -o <dir>` *(alias: `aegis export`)*
Exports the **public** Caddy verification bundle for a scope so Caddy can validate client certificates sent to it. **Never exports the Root CA private key.**

```
aegis export --scope <scope> -o <output_dir> [OPTIONS]

Options:
  -s, --scope <scope>       Target scope (required)
  -o, --output <dir>        Destination directory (required)
  --caddy-snippet           Also write a ready-to-import `aegis.caddy` snippet
  --caddy-dir <path>        Server path used inside `aegis.caddy` [default: /etc/aegis]
  --force                   Overwrite existing files in output_dir
```

**Files written:**
- `<output_dir>/ca.pem` (`0644`) — Scope Root CA public certificate.
- `<output_dir>/crl.pem` (`0644`) — Freshly signed X.509 v2 CRL.
- `<output_dir>/aegis.caddy` (`0644`, if `--caddy-snippet`) — Ready-to-use Caddy global block + `(aegis)` snippet.

#### `aegis scope passwd --scope <scope>`
Prompts for current passphrase, then new passphrase twice; re-encrypts `<scope>.aegis` with a fresh Argon2id salt and XChaCha20-Poly1305 nonce.

#### `aegis scope delete --scope <scope>`
Prompts for passphrase and asks the user to type the scope name to confirm permanent deletion of `<scope>.aegis` (requires `--yes` in non-interactive mode).

---

### 3.2 `aegis new` — Issue a Client Certificate

```
aegis new --scope <scope> --username <user> [OPTIONS]

Options:
  -s, --scope <scope>           Scope to issue under (required)
  -u, --username <user>         Username embedded as CN & SAN (required)
  -g, --groups <g1,g2,...>      Comma-separated groups (repeatable; optional)
  -o, --output <dir>            Output directory [default: ./<scope>-<username>]
  --days <days>                 Validity in days [default: scope default (90)]
  --format <all|p12|pem>        Bundle format to write [default: all]
  --p12-prompt                  Prompt for a custom PKCS#12 passphrase
  --no-p12-passphrase           Create PKCS#12 with empty passphrase (warns)
  --note <text>                 Optional operator note (e.g., "MacBook Pro")
  --force                       Overwrite existing files in output_dir
```

**Example:**
```
$ aegis new --scope prod --username alice --groups admin,ops -o ./alice-prod
Passphrase for scope "prod": ••••••••

✓ Issued client certificate

  Scope       prod
  Username    alice
  Groups      admin, ops
  Serial      7c210e94a1f38b0255d9c61e4b3a801f
  Expires     2027-03-15 19:05 UTC (90 days)

  Written to ./alice-prod/
    alice.p12    PKCS#12 bundle (browser / OS keychain)
    alice.crt    Client certificate (PEM)
    alice.key    Client private key (PEM, mode 0600)
    ca.pem       Scope CA certificate (PEM)

  PKCS#12 import passphrase (shown once):
    H7KP-4M9W-QX2N-8V5R-B3TJ
```

---

### 3.3 `aegis list` — List Scopes or Certificates

```
aegis list [OPTIONS]

Options:
  -s, --scope <scope>           Scope to unlock and list certs from
  --status <active|revoked|expired|all>  Filter by status [default: all]
  --user <username>             Filter by username
  --group <group>               Filter by group membership
```

- **Without `--scope`**: behaves identically to `aegis scope list` (no passphrase required).
- **With `--scope`**: prompts for passphrase and renders a formatted table:

```
$ aegis list --scope prod
Passphrase for scope "prod": ••••••••

SCOPE: prod (3 certificates: 2 active, 1 revoked)

  SERIAL    USER    GROUPS      STATUS    ISSUED      EXPIRES     NOTE
  7c210e94  alice   admin, ops  ● active  2026-12-15  2027-03-15  MacBook Pro
  9a04f112  bob     dev         ● active  2026-12-15  2027-03-15  Linux desktop
  3d88b201  carol   ops         ✕ revoked 2026-12-01  2027-03-01  lost phone
```

*(Note: table displays the 8-char serial prefix; `--json` or `aegis inspect` shows the full 32-char hex serial.)*

---

### 3.4 `aegis inspect` — Inspect a Certificate

```
aegis inspect <cert-file-or-serial> [--scope <scope>]
```

- If the argument is an existing file path (e.g., `./alice-prod/alice.crt`): parses and displays Subject, Scope (`aegisScope`), Groups (`aegisGroups`), Serial, Validity, and SHA-256 fingerprint **without requiring any passphrase**.
- Otherwise, requires `--scope <scope>`, unlocks the scope, matches by full serial or unique prefix (≥ 6 hex chars), and displays complete metadata including revocation status and note.

---

### 3.5 `aegis revoke` — Revoke Certificate(s)

```
aegis revoke --scope <scope> (<serial> | --username <user>) [OPTIONS]

Options:
  -s, --scope <scope>           Target scope (required)
  --username <user>             Revoke all active certs for this user (prompts confirm)
  --reason <reason>             unspecified | key-compromise | affiliation-changed |
                                superseded | cessation [default: unspecified]
  -o, --output <dir>            Immediately export updated `crl.pem` to <dir>
  --yes                         Skip confirmation prompt for `--username` bulk revoke
```

**Flow:**
1. Prompts for scope passphrase.
2. Resolves serial (full or unique ≥6-char hex prefix) or all active certs for `--username`.
3. Marks certificate(s) revoked, increments `crl_number`, atomically saves `<scope>.aegis`.
4. If `-o <dir>` is given, writes updated `<dir>/crl.pem`; otherwise prints a clear reminder:
   `Next step: deploy updated CRL to Caddy via \`aegis export --scope prod -o <dir>\`.`

---

### 3.6 `aegis verify` — Local Certificate Verification

```
aegis verify --scope <scope> <cert.pem> [--require-group <g>...]
```

Unlocks `<scope>`, verifies `<cert.pem>` against the scope's Root CA, checks expiration, checks revocation against the current CRL, checks `aegisScope`, and optionally checks group requirements. Exits `0` on valid, `1` on invalid/revoked/unauthorized — useful for debugging before deploying to Caddy.

---

## 4. Exit Codes

| Code | Meaning |
|---|---|
| `0` | Success |
| `1` | General / runtime / verification failure |
| `2` | Invalid CLI arguments or validation error (bad scope/username/group syntax) |
| `3` | Authentication failure (wrong scope passphrase or tampered vault) |
| `4` | Resource not found (scope or certificate serial does not exist) |
| `5` | Resource already exists (scope exists, or output file exists without `--force`) |

---

## 5. Phase 2: Mock CLI Specification

Before implementing real Argon2id/X.509/PKCS#12 cryptography in Phase 3, Phase 2 builds a **fully interactive, styled mock CLI** in Rust (`cli/`) using `clap` + terminal styling crates (`owo-colors` / `comfy-table` / `rpassword` / `indicatif`) with an in-memory/mock JSON store so the operator can test:
- Every command, flag combination, error message, and help screen (`--help`).
- Passphrase prompt flow and confirmation UX.
- Output card layouts, tables, badges, `--json` output, and `--no-color` degradation.
- End-to-end operator ergonomics (`scope init` → `export` → `new` → `list` → `inspect` → `revoke`) before freezing the CLI contract for Phase 3.
