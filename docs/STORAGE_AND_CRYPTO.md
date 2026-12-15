# Storage & Cryptography Specification

This document defines the exact on-disk storage layout, encryption envelope, vault schema, X.509 certificate profile, custom OIDs, CRL format, and PKCS#12 export format shared by `aegis` (Rust) and `caddy-aegis` (Go).

---

## 1. Local Storage Layout

`aegis` stores all state under `$AEGIS_HOME` (default: `~/.aegis`, overridable via `--home <path>` or `AEGIS_HOME`).

```
$AEGIS_HOME/                     # mode 0700
└── scopes/                      # mode 0700
    ├── prod.aegis               # mode 0600 (encrypted vault)
    └── staging.aegis            # mode 0600 (encrypted vault)
```

### Plaintext Leakage Guarantee
- The **only** information readable without a scope's passphrase is the list of scope names (`scopes/<name>.aegis`).
- No separate plaintext index, SQLite database, audit log, CA certificate, or config file exists inside `$AEGIS_HOME`.
- **Scope name validation**: `^[a-z0-9][a-z0-9._-]{0,62}$` (lowercase ASCII, no path separators, no leading dot, max 63 chars). Rejects `..`, `/`, `\`, spaces, and uppercase to prevent path traversal and cross-OS case-sensitivity collisions.

### Concurrency & Atomic Persistence
- **Locking**: Mutations acquire an exclusive advisory file lock on `scopes/.<name>.lock` (or `flock` on the vault file) before reading and writing.
- **Atomic writes**: Every save writes the complete new vault file to `scopes/.<name>.aegis.tmp.<random>` with mode `0600`, calls `sync_all()`, atomically `rename`s over `scopes/<name>.aegis`, and `fsync`s the `scopes/` directory.
- **Memory hygiene**: Passphrases, derived keys, CA private key PEM/DER, client private key PEM/DER, and decrypted vault JSON buffers are wrapped in `zeroize::Zeroizing<T>` so secrets are scrubbed on drop.

---

## 2. Encrypted Scope Vault Format (`.aegis`)

Each `<scope>.aegis` file is a UTF-8 JSON envelope containing only cryptographic parameters and AEAD ciphertext:

```json
{
  "format": "aegis-vault",
  "version": 1,
  "kdf": {
    "algorithm": "argon2id",
    "m_cost_kib": 65536,
    "t_cost": 3,
    "p_cost": 1,
    "salt_b64": "<base64url-no-pad, 16 bytes>"
  },
  "cipher": {
    "algorithm": "xchacha20-poly1305",
    "nonce_b64": "<base64url-no-pad, 24 bytes>"
  },
  "ciphertext_b64": "<base64url-no-pad, AEAD(plaintext_json)>"
}
```

### Cryptographic Parameters
- **KDF**: Argon2id (RFC 9106)
  - `m_cost_kib = 65536` (64 MiB), `t_cost = 3`, `p_cost = 1`, output length = 32 bytes.
  - Salt: 16 bytes from OS CSPRNG (`OsRng`), regenerated on **every** vault write.
- **AEAD**: XChaCha20-Poly1305 (256-bit key, 192-bit / 24-byte nonce, 128-bit Poly1305 tag).
  - Nonce: 24 bytes from OS CSPRNG, regenerated on **every** vault write.
- **Associated Authenticated Data (AAD)**:
  Canonical UTF-8 string bound to the AEAD tag:
  ```
  aegis-vault:v1:<scope_name>:argon2id:<m_cost_kib>:<t_cost>:<p_cost>:<salt_b64>:xchacha20-poly1305
  ```
  Binding `<scope_name>` and KDF parameters prevents:
  - Silent renaming of `staging.aegis` to `prod.aegis`.
  - Parameter-downgrade or envelope-swapping attacks.
- **Wrong passphrase handling**: AEAD decryption fails cleanly with a uniform error (`failed to unlock scope "<name>": wrong passphrase or corrupted vault`). No partial plaintext is ever exposed.

---

## 3. Decrypted Vault Payload Schema (v1)

Inside the AEAD ciphertext is UTF-8 JSON:

```json
{
  "schema_version": 1,
  "scope": "prod",
  "created_at": "2026-12-15T19:00:00Z",
  "defaults": {
    "cert_ttl_days": 90,
    "crl_ttl_days": 365
  },
  "ca": {
    "algorithm": "ecdsa-p256",
    "subject_cn": "Aegis Scope CA - prod",
    "serial_hex": "3f9a1c84b2e0715d0a4b8821c0e4f912",
    "not_before": "2026-12-15T18:55:00Z",
    "not_after": "2036-12-15T19:00:00Z",
    "fingerprint_sha256": "ab:cd:...",
    "cert_pem": "-----BEGIN CERTIFICATE-----\n...\n-----END CERTIFICATE-----\n",
    "key_pem": "-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----\n"
  },
  "crl_number": 1,
  "certs": [
    {
      "serial_hex": "7c210e94a1f38b0255d9c61e4b3a801f",
      "username": "alice",
      "groups": ["admin", "ops"],
      "issued_at": "2026-12-15T19:05:00Z",
      "not_before": "2026-12-15T19:00:00Z",
      "not_after": "2027-03-15T19:05:00Z",
      "fingerprint_sha256": "12:34:...",
      "cert_pem": "-----BEGIN CERTIFICATE-----\n...\n-----END CERTIFICATE-----\n",
      "note": "MacBook Pro",
      "revoked": null
    }
  ]
}
```

When revoked, `"revoked"` is populated:

```json
"revoked": {
  "revoked_at": "2026-12-20T10:15:00Z",
  "reason": "key_compromise"
}
```

### Allowed Revocation Reasons (RFC 5280 §5.3.1)
- `unspecified` (0)
- `key_compromise` (1)
- `affiliation_changed` (3)
- `superseded` (4)
- `cessation_of_operation` (5)

---

## 4. X.509 Certificate & Key Specification

### 4.1 Key Algorithm: ECDSA P-256 (`secp256r1` + SHA-256)
Both Scope Root CAs and Client Certificates use **ECDSA P-256 with SHA-256** (`ecdsa-with-SHA256`, OID `1.2.840.10045.4.3.2`).

**Why ECDSA P-256 over Ed25519 or RSA:**
- Universal client-cert and PKCS#12 support across macOS Keychain, Safari, Chrome, Firefox, Windows Cert Store, iOS/Android, `curl`, OpenSSL, Go `crypto/tls`, and Rust (`rcgen`/`p256`). (Ed25519 client certs still hit PKCS#12 and Keychain import failures on Apple/Windows platforms.)
- Compact certificates and fast TLS handshakes compared to RSA-2048/4096.

### 4.2 Serial Numbers
- Generated as **cryptographically random 128-bit positive integers** (16 bytes with the MSB cleared to ensure positive ASN.1 `INTEGER`, non-zero), formatted as 32-character lowercase hex (`serial_hex`) without leading `0x`.
- Checked for uniqueness against the scope's existing certificates and CA serial before signing.
- In CLI commands (`aegis revoke`, `aegis inspect`), users may pass either the full hex serial or an unambiguous **hex prefix** (minimum 6 hex chars, similar to git commit hashes).

### 4.3 Scope Root CA Certificate Profile
| Field | Value |
|---|---|
| Version | X.509 v3 |
| Serial Number | Random 128-bit positive integer |
| Subject / Issuer | `CN=Aegis Scope CA - <scope>`, `O=Aegis` |
| Validity | `notBefore = now - 5m`, `notAfter = now + ca_days` (default `3650d` / 10 years; RFC 5280 `UTCTime` through 2049, `GeneralizedTime` 2050+) |
| BasicConstraints | `CA:TRUE, pathlen:0` (**critical**) |
| KeyUsage | `keyCertSign`, `cRLSign` (**critical**) |
| SubjectKeyIdentifier | RFC 7093 method 1 (160-bit truncated SHA-256 hash of public key) |

`pathlen:0` guarantees this CA cannot delegate signing authority to any intermediate CA.

### 4.4 Client Certificate Profile
| Field | Value |
|---|---|
| Version | X.509 v3 |
| Serial Number | Random 128-bit positive integer |
| Subject | `CN=<username>`, `O=aegis:<scope>` |
| Issuer | Scope Root CA Subject |
| Validity | `notBefore = now - 5m`, `notAfter = now + cert_ttl_days` (default `90d`) |
| BasicConstraints | `CA:FALSE` (**critical**) |
| KeyUsage | `digitalSignature` (**critical**) |
| ExtendedKeyUsage | `id-kp-clientAuth` (`1.3.6.1.5.5.7.3.2`) (non-critical) |
| SubjectAltName | URI: `aegis://<scope>/<username>` |
| SubjectKeyIdentifier | Hash of client public key |
| AuthorityKeyIdentifier | KeyIdentifier matching Scope Root CA SKI |
| **Aegis Groups Extension** | Custom OID (see §4.5), **non-critical** |
| **Aegis Scope Extension** | Custom OID (see §4.5), **non-critical** |

Setting `Subject` to `CN=<username>, O=aegis:<scope>` ensures browsers display a clear, recognizable identity in their mTLS certificate picker dialog (e.g., `alice` / `aegis:prod`).

### 4.5 Custom X.509 v3 Extensions (Canonical Identity Claims)

Aegis encodes identity claims under a deterministic private OID arc whose components all fit within signed 32-bit integers (`<= 2^31 - 1`), ensuring universal compatibility across Go's `encoding/asn1.ObjectIdentifier` (`[]int`), Rust (`rcgen`/`der`/`x509-cert`), OpenSSL, and OS certificate viewers. *(Note: ITU-T `2.25.<128-bit UUID>` OIDs are intentionally avoided because Go's standard `encoding/asn1` rejects arc components exceeding `int32`/`int64`.)*

- **Aegis Base OID**: `1.3.6.1.4.1.157479520` *(derived from `sha256("github.com/noblephox/aegis")[:4] & 0x3FFFFFFF`, well clear of IANA's sequential ~65k PEN range)*

| Extension | OID | Critical | ASN.1 Type | Semantics |
|---|---|---|---|---|
| `aegisGroups` | `1.3.6.1.4.1.157479520.1` | `false` | `SEQUENCE OF UTF8String` | Sorted, deduplicated list of group names (may be empty `SEQUENCE {}`). |
| `aegisScope` | `1.3.6.1.4.1.157479520.2` | `false` | `UTF8String` | Exact scope name matching the issuing Scope Root CA. |

**Why non-critical?**
Standard TLS stacks (Go `crypto/tls`, browsers, OpenSSL) perform RFC 5280 chain validation and reject unknown *critical* extensions. Marking them non-critical allows the TLS layer to verify the cryptographic chain cleanly while `caddy-aegis` explicitly parses and enforces both extensions as mandatory on every request.

### 4.6 Input Validation Rules
- **Username**: `^[a-zA-Z0-9][a-zA-Z0-9._@-]{0,127}$` (supports handles like `alice`, `alice.smith`, or emails like `alice@example.com`).
- **Group name**: `^[a-z0-9][a-z0-9._-]{0,63}$` (lowercase, trimmed, deduplicated, sorted lexicographically before encoding).
- **Empty groups**: Valid! A user issued with no `--groups` flag gets an empty `SEQUENCE {}` in `aegisGroups`. They are allowed on endpoints configured with `import aegis` (no group restriction), and denied on endpoints requiring specific groups (e.g., `import aegis admin`).

---

## 5. Certificate Revocation List (CRL v2)

Whenever `aegis export` (or `aegis revoke -o <dir>`) runs, Aegis generates a fresh **X.509 v2 CRL** (`crl.pem`) signed by the Scope Root CA:

| Field | Value |
|---|---|
| Version | v2 (integer `1`) |
| Issuer | Scope Root CA Subject |
| Signature Algorithm | `ecdsa-with-SHA256` |
| `thisUpdate` | `now - 5m` |
| `nextUpdate` | `now + crl_ttl_days` (default `365d`) |
| `cRLNumber` extension (`2.5.29.20`) | Monotonically increasing integer (`vault.crl_number`) |
| `authorityKeyIdentifier` (`2.5.29.35`) | Scope Root CA SKI |
| `revokedCertificates` | All revoked certs in the scope (serial, `revocationDate`, and `cRLReason` extension — omitted for `unspecified` per RFC 5280 §5.3.1) |

- Even with 0 revoked certificates, Aegis outputs a valid, signed empty CRL so Caddy always has a uniform file to load.
- `crl_number` increments on every revocation and on every fresh CRL generation if desired, allowing `caddy-aegis` to reject rollback to an older CRL file.

---

## 6. Client Certificate Output Formats

When `aegis new` writes to `-o <output_dir>`:

| File | Mode | Included when | Contents |
|---|---|---|---|
| `<username>.p12` | `0600` | `--format all` (default) or `--format p12` | PKCS#12 archive containing client cert, client private key, and Scope CA cert. Friendly name set to `<username> (aegis:<scope>)`. |
| `<username>.crt` | `0600` | `--format all` (default) or `--format pem` | Client X.509 certificate (PEM). |
| `<username>.key` | `0600` | `--format all` (default) or `--format pem` | Client PKCS#8 private key (PEM). |
| `ca.pem` | `0644` | `--format all` (default) or `--format pem` | Scope Root CA public certificate (PEM). |

### PKCS#12 Compatibility
- Encrypted using **PBES2 with AES-256-CBC + PBKDF2-HMAC-SHA256 (150,000 encryption & MAC iterations)** (modern PKCS#12 compatible with macOS 12+, iOS 15+, Windows 10/11, OpenSSL 3/4, Chrome, and Firefox).
- By default, `aegis new` generates a **100-bit entropy one-time import passphrase** (20 random characters from an unambiguous 32-char Crockford-style alphabet grouped as `XXXX-XXXX-XXXX-XXXX-XXXX`) and prints it once in the terminal summary (or `<serial>\t<passphrase>` under `--quiet`) — avoiding an extra interactive prompt while ensuring the `.p12` file is strongly protected on disk.
- Users may override with `--p12-prompt` (enter a custom non-empty `.p12` passphrase) or `--no-p12-passphrase` (empty passphrase for non-interactive/automated use, with a clear warning).
