use std::fs;
use std::path::{Path, PathBuf};

use chrono::{DateTime, Duration, Utc};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::error::{AegisError, Result};

/// Fixed Aegis OIDs from docs/STORAGE_AND_CRYPTO.md §4.5.
pub const OID_AEGIS_GROUPS: &str = "1.3.6.1.4.1.157479520.1";
pub const OID_AEGIS_SCOPE: &str = "1.3.6.1.4.1.157479520.2";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MockVaultEnvelope {
    pub format: String,
    pub version: u32,
    pub mock: bool,
    pub salt_hex: String,
    pub passphrase_hash_hex: String,
    pub payload: VaultPayload,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VaultPayload {
    pub schema_version: u32,
    pub scope: String,
    pub created_at: DateTime<Utc>,
    pub defaults: ScopeDefaults,
    pub ca: CaRecord,
    pub crl_number: u64,
    pub certs: Vec<CertRecord>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScopeDefaults {
    pub cert_ttl_days: u32,
    pub crl_ttl_days: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CaRecord {
    pub algorithm: String,
    pub subject_cn: String,
    pub serial_hex: String,
    pub not_before: DateTime<Utc>,
    pub not_after: DateTime<Utc>,
    pub fingerprint_sha256: String,
    pub cert_pem: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CertRecord {
    pub serial_hex: String,
    pub username: String,
    pub groups: Vec<String>,
    pub issued_at: DateTime<Utc>,
    pub not_before: DateTime<Utc>,
    pub not_after: DateTime<Utc>,
    pub fingerprint_sha256: String,
    pub cert_pem: String,
    pub note: Option<String>,
    pub revoked: Option<RevocationRecord>,
}

impl CertRecord {
    pub fn status(&self, now: DateTime<Utc>) -> &'static str {
        if self.revoked.is_some() {
            "revoked"
        } else if now > self.not_after {
            "expired"
        } else {
            "active"
        }
    }

    pub fn short_serial(&self) -> &str {
        &self.serial_hex[..8.min(self.serial_hex.len())]
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RevocationRecord {
    pub revoked_at: DateTime<Utc>,
    pub reason: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ParsedMockCert {
    pub serial_hex: String,
    pub scope: String,
    pub username: String,
    pub groups: Vec<String>,
    pub not_before: DateTime<Utc>,
    pub not_after: DateTime<Utc>,
    pub fingerprint_sha256: String,
    pub ca_fingerprint_sha256: String,
}

pub struct MockStore {
    scopes_dir: PathBuf,
}

impl MockStore {
    pub fn new(home: &Path) -> Self {
        Self {
            scopes_dir: home.join("scopes"),
        }
    }

    pub fn scope_path(&self, scope: &str) -> PathBuf {
        self.scopes_dir.join(format!("{scope}.aegis"))
    }

    pub fn list_scopes(&self) -> Result<Vec<String>> {
        if !self.scopes_dir.exists() {
            return Ok(Vec::new());
        }
        let mut names = Vec::new();
        for entry in fs::read_dir(&self.scopes_dir)? {
            let entry = entry?;
            let path = entry.path();
            if path.extension().and_then(|s| s.to_str()) == Some("aegis") {
                if let Some(stem) = path.file_stem().and_then(|s| s.to_str()) {
                    names.push(stem.to_string());
                }
            }
        }
        names.sort();
        Ok(names)
    }

    pub fn init_scope(
        &self,
        scope: &str,
        passphrase: &str,
        ca_days: u32,
        default_ttl: u32,
        crl_days: u32,
    ) -> Result<VaultPayload> {
        let path = self.scope_path(scope);
        if path.exists() {
            return Err(
                AegisError::already_exists(format!("scope \"{scope}\" already exists"))
                    .with_hint("Use `aegis scope info --scope <name>` to inspect it."),
            );
        }

        ensure_dir_0700(self.scopes_dir.parent().unwrap_or(&self.scopes_dir))?;
        ensure_dir_0700(&self.scopes_dir)?;

        let now = Utc::now();
        let serial_hex = random_serial_hex();
        let fingerprint_sha256 = random_fingerprint();
        let cert_pem = format!(
            "-----BEGIN CERTIFICATE-----\n\
             # AEGIS MOCK ROOT CA (Phase 2 UX prototype — not real X.509)\n\
             # Subject: CN=Aegis Scope CA - {scope}, O=Aegis\n\
             # Serial: {serial_hex}\n\
             # Fingerprint: {fingerprint_sha256}\n\
             # BasicConstraints: CA:TRUE, pathlen:0\n\
             -----END CERTIFICATE-----\n"
        );

        let payload = VaultPayload {
            schema_version: 1,
            scope: scope.to_string(),
            created_at: now,
            defaults: ScopeDefaults {
                cert_ttl_days: default_ttl,
                crl_ttl_days: crl_days,
            },
            ca: CaRecord {
                algorithm: "ecdsa-p256".to_string(),
                subject_cn: format!("Aegis Scope CA - {scope}"),
                serial_hex,
                not_before: now - Duration::minutes(5),
                not_after: now + Duration::days(i64::from(ca_days)),
                fingerprint_sha256,
                cert_pem,
            },
            crl_number: 1,
            certs: Vec::new(),
        };

        self.save_scope(scope, passphrase, &payload)?;
        Ok(payload)
    }

    pub fn load_scope(&self, scope: &str, passphrase: &str) -> Result<VaultPayload> {
        let path = self.scope_path(scope);
        if !path.exists() {
            return Err(
                AegisError::not_found(format!("scope \"{scope}\" does not exist")).with_hint(
                    format!("Create it first with `aegis scope init {scope}`."),
                ),
            );
        }

        let raw = fs::read_to_string(&path)?;
        let env: MockVaultEnvelope = serde_json::from_str(&raw).map_err(|_| {
            AegisError::auth(format!(
                "failed to unlock scope \"{scope}\": corrupted vault"
            ))
        })?;

        let expected = hash_passphrase(scope, &env.salt_hex, passphrase);
        if expected != env.passphrase_hash_hex || env.payload.scope != scope {
            return Err(AegisError::auth(format!(
                "failed to unlock scope \"{scope}\": wrong passphrase or corrupted vault"
            )));
        }

        Ok(env.payload)
    }

    pub fn save_scope(&self, scope: &str, passphrase: &str, payload: &VaultPayload) -> Result<()> {
        ensure_dir_0700(self.scopes_dir.parent().unwrap_or(&self.scopes_dir))?;
        ensure_dir_0700(&self.scopes_dir)?;

        let salt_hex = random_hex(16);
        let passphrase_hash_hex = hash_passphrase(scope, &salt_hex, passphrase);

        let env = MockVaultEnvelope {
            format: "aegis-mock-vault".to_string(),
            version: 1,
            mock: true,
            salt_hex,
            passphrase_hash_hex,
            payload: payload.clone(),
        };

        let bytes = serde_json::to_vec_pretty(&env)
            .map_err(|e| AegisError::general(format!("failed to serialize vault: {e}")))?;

        let dest = self.scope_path(scope);
        let tmp = self
            .scopes_dir
            .join(format!(".{scope}.aegis.tmp.{}", random_hex(6)));
        write_file_mode(&tmp, &bytes, 0o600)?;
        fs::rename(&tmp, &dest)?;
        Ok(())
    }

    pub fn delete_scope(&self, scope: &str) -> Result<()> {
        let path = self.scope_path(scope);
        if !path.exists() {
            return Err(AegisError::not_found(format!(
                "scope \"{scope}\" does not exist"
            )));
        }
        fs::remove_file(&path)?;
        Ok(())
    }

    pub fn issue_cert(
        &self,
        vault: &mut VaultPayload,
        username: &str,
        groups: Vec<String>,
        days: Option<u32>,
        note: Option<String>,
    ) -> CertRecord {
        let now = Utc::now();
        let ttl = days.unwrap_or(vault.defaults.cert_ttl_days);
        let serial_hex = random_serial_hex();
        let fingerprint_sha256 = random_fingerprint();

        let meta = ParsedMockCert {
            serial_hex: serial_hex.clone(),
            scope: vault.scope.clone(),
            username: username.to_string(),
            groups: groups.clone(),
            not_before: now - Duration::minutes(5),
            not_after: now + Duration::days(i64::from(ttl)),
            fingerprint_sha256: fingerprint_sha256.clone(),
            ca_fingerprint_sha256: vault.ca.fingerprint_sha256.clone(),
        };
        let meta_json = serde_json::to_string(&meta).unwrap_or_default();

        let cert_pem = format!(
            "-----BEGIN CERTIFICATE-----\n\
             # AEGIS MOCK CLIENT CERT (Phase 2 UX prototype — not real X.509)\n\
             # AEGIS-MOCK-META:{meta_json}\n\
             # Subject: CN={username}, O=aegis:{scope}\n\
             # OID {OID_AEGIS_SCOPE}: {scope}\n\
             # OID {OID_AEGIS_GROUPS}: {groups:?}\n\
             # Serial: {serial_hex}\n\
             -----END CERTIFICATE-----\n",
            scope = vault.scope
        );

        let record = CertRecord {
            serial_hex,
            username: username.to_string(),
            groups,
            issued_at: now,
            not_before: meta.not_before,
            not_after: meta.not_after,
            fingerprint_sha256,
            cert_pem,
            note,
            revoked: None,
        };
        vault.certs.push(record.clone());
        record
    }

    pub fn render_crl_pem(vault: &VaultPayload) -> String {
        let now = Utc::now();
        let next = now + Duration::days(i64::from(vault.defaults.crl_ttl_days));
        let mut revoked_lines = String::new();
        for c in &vault.certs {
            if let Some(rev) = &c.revoked {
                revoked_lines.push_str(&format!(
                    "# Revoked: serial={} user={} at={} reason={}\n",
                    c.serial_hex,
                    c.username,
                    rev.revoked_at.to_rfc3339(),
                    rev.reason
                ));
            }
        }
        format!(
            "-----BEGIN X509 CRL-----\n\
             # AEGIS MOCK CRL v2 (Phase 2 UX prototype — not real X.509)\n\
             # Issuer: {issuer}\n\
             # CRL Number: {num}\n\
             # ThisUpdate: {this}\n\
             # NextUpdate: {next}\n\
             {revoked_lines}\
             -----END X509 CRL-----\n",
            issuer = vault.ca.subject_cn,
            num = vault.crl_number,
            this = now.to_rfc3339(),
            next = next.to_rfc3339(),
        )
    }

    pub fn render_caddy_snippet(scope: &str, caddy_dir: &str) -> String {
        format!(
            "# Generated by `aegis export --scope {scope} --caddy-snippet`\n\
             # Place ca.pem and crl.pem in {caddy_dir}/ (root:caddy, 0640)\n\
             \n\
             {{\n\
                 aegis {{\n\
                     scope {scope}\n\
                     ca_cert {caddy_dir}/ca.pem\n\
                     crl {caddy_dir}/crl.pem\n\
                     reload_interval 5s\n\
                 }}\n\
             }}\n\
             \n\
             (aegis_tls) {{\n\
                 tls {{\n\
                     client_auth {{\n\
                         mode require_and_verify\n\
                         trust_pool aegis\n\
                     }}\n\
                 }}\n\
             }}\n\
             \n\
             (aegis) {{\n\
                 import aegis_tls\n\
                 aegis {{args[:]}}\n\
             }}\n"
        )
    }

    pub fn parse_mock_cert_file(path: &Path) -> Result<ParsedMockCert> {
        let content = fs::read_to_string(path).map_err(|e| {
            AegisError::not_found(format!(
                "failed to read certificate file {}: {e}",
                path.display()
            ))
        })?;
        for line in content.lines() {
            if let Some(json_str) = line.strip_prefix("# AEGIS-MOCK-META:") {
                return serde_json::from_str(json_str).map_err(|e| {
                    AegisError::general(format!(
                        "failed to parse mock certificate metadata in {}: {e}",
                        path.display()
                    ))
                });
            }
        }
        Err(AegisError::general(format!(
            "{} is not a valid Aegis mock certificate file",
            path.display()
        )))
    }
}

pub fn resolve_serial<'a>(vault: &'a VaultPayload, prefix: &str) -> Result<&'a CertRecord> {
    let matches: Vec<&CertRecord> = vault
        .certs
        .iter()
        .filter(|c| c.serial_hex.starts_with(prefix))
        .collect();
    match matches.len() {
        0 => Err(AegisError::not_found(format!(
            "no certificate with serial matching \"{prefix}\" in scope \"{}\"",
            vault.scope
        ))),
        1 => Ok(matches[0]),
        n => Err(AegisError::validation(format!(
            "ambiguous serial prefix \"{prefix}\" matches {n} certificates; provide more hex characters"
        ))),
    }
}

pub fn check_output_conflicts(paths: &[PathBuf], force: bool) -> Result<()> {
    if force {
        return Ok(());
    }
    for p in paths {
        if p.exists() {
            return Err(
                AegisError::already_exists(format!("output file already exists: {}", p.display()))
                    .with_hint("Re-run with --force to overwrite existing files."),
            );
        }
    }
    Ok(())
}

pub fn write_file_mode(path: &Path, data: &[u8], mode: u32) -> Result<()> {
    fs::write(path, data)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(mode))?;
    }
    #[cfg(not(unix))]
    let _ = mode;
    Ok(())
}

pub fn ensure_dir_0700(path: &Path) -> Result<()> {
    if !path.exists() {
        fs::create_dir_all(path)?;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o700))?;
    }
    Ok(())
}

pub fn default_aegis_home() -> Result<PathBuf> {
    if let Ok(home) = std::env::var("HOME") {
        return Ok(PathBuf::from(home).join(".aegis"));
    }
    if let Ok(profile) = std::env::var("USERPROFILE") {
        return Ok(PathBuf::from(profile).join(".aegis"));
    }
    Err(AegisError::general(
        "could not determine home directory; pass --home or set AEGIS_HOME",
    ))
}

fn hash_passphrase(scope: &str, salt_hex: &str, passphrase: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(b"aegis-mock-kdf-v1:");
    hasher.update(scope.as_bytes());
    hasher.update(b":");
    hasher.update(salt_hex.as_bytes());
    hasher.update(b":");
    hasher.update(passphrase.as_bytes());
    hex::encode(hasher.finalize())
}

fn random_hex(num_bytes: usize) -> String {
    let mut buf = vec![0u8; num_bytes];
    rand::thread_rng().fill_bytes(&mut buf);
    hex::encode(buf)
}

fn random_serial_hex() -> String {
    let mut buf = [0u8; 16];
    rand::thread_rng().fill_bytes(&mut buf);
    buf[0] &= 0x7f; // positive ASN.1 INTEGER
    if buf.iter().all(|&b| b == 0) {
        buf[15] = 1;
    }
    hex::encode(buf)
}

fn random_fingerprint() -> String {
    let mut buf = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut buf);
    buf.iter()
        .map(|b| format!("{b:02x}"))
        .collect::<Vec<_>>()
        .join(":")
}
