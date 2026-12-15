use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};

use chrono::{DateTime, Utc};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use zeroize::{Zeroize, Zeroizing};

use crate::crypto::{decrypt_vault, encrypt_vault, VaultEnvelope};
use crate::error::{AegisError, Result};
use crate::pki::{self, GeneratedClient, RevokedEntry};

pub const VAULT_SCHEMA_VERSION: u32 = 1;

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

impl Drop for VaultPayload {
    fn drop(&mut self) {
        self.ca.key_pem.zeroize();
    }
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
    pub key_pem: String,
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

/// Exclusive advisory file lock guard for a scope.
pub struct ScopeLock {
    _file: File,
}

pub struct VaultStore {
    scopes_dir: PathBuf,
}

impl VaultStore {
    pub fn new(home: &Path) -> Self {
        Self {
            scopes_dir: home.join("scopes"),
        }
    }

    pub fn scope_path(&self, scope: &str) -> PathBuf {
        self.scopes_dir.join(format!("{scope}.aegis"))
    }

    fn lock_path(&self, scope: &str) -> PathBuf {
        self.scopes_dir.join(format!(".{scope}.lock"))
    }

    pub fn acquire_lock(&self, scope: &str) -> Result<ScopeLock> {
        ensure_dir_0700(self.scopes_dir.parent().unwrap_or(&self.scopes_dir))?;
        ensure_dir_0700(&self.scopes_dir)?;
        let path = self.lock_path(scope);
        let file = OpenOptions::new()
            .create(true)
            .read(true)
            .write(true)
            .truncate(false)
            .open(&path)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&path, fs::Permissions::from_mode(0o600));
        }
        file.lock()
            .map_err(|e| AegisError::general(format!("failed to lock scope \"{scope}\": {e}")))?;
        Ok(ScopeLock { _file: file })
    }

    /// List all scope names on disk without unlocking any vault.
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
                    if !stem.starts_with('.') {
                        names.push(stem.to_string());
                    }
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
        let _lock = self.acquire_lock(scope)?;
        let path = self.scope_path(scope);
        if path.exists() {
            return Err(
                AegisError::already_exists(format!("scope \"{scope}\" already exists"))
                    .with_hint(format!("Inspect it with `aegis scope info --scope {scope}`.")),
            );
        }

        let ca = pki::generate_scope_ca(scope, ca_days)?;
        let payload = VaultPayload {
            schema_version: VAULT_SCHEMA_VERSION,
            scope: scope.to_string(),
            created_at: Utc::now(),
            defaults: ScopeDefaults {
                cert_ttl_days: default_ttl,
                crl_ttl_days: crl_days,
            },
            ca: CaRecord {
                algorithm: "ecdsa-p256".to_string(),
                subject_cn: ca.subject_cn,
                serial_hex: ca.serial_hex,
                not_before: ca.not_before,
                not_after: ca.not_after,
                fingerprint_sha256: ca.fingerprint_sha256,
                cert_pem: ca.cert_pem,
                key_pem: (*ca.key_pem).clone(),
            },
            crl_number: 1,
            certs: Vec::new(),
        };

        self.save_scope_unlocked(scope, passphrase, &payload)?;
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
        let env: VaultEnvelope = serde_json::from_str(&raw).map_err(|_| {
            AegisError::auth(format!(
                "failed to unlock scope \"{scope}\": wrong passphrase or corrupted vault"
            ))
        })?;

        let plaintext = decrypt_vault(scope, passphrase, &env)?;
        let payload: VaultPayload = serde_json::from_slice(&plaintext).map_err(|_| {
            AegisError::auth(format!(
                "failed to unlock scope \"{scope}\": corrupted vault payload"
            ))
        })?;

        if payload.scope != scope {
            return Err(AegisError::auth(format!(
                "failed to unlock scope \"{scope}\": scope name mismatch in vault"
            )));
        }

        Ok(payload)
    }

    pub fn save_scope_unlocked(
        &self,
        scope: &str,
        passphrase: &str,
        payload: &VaultPayload,
    ) -> Result<()> {
        ensure_dir_0700(self.scopes_dir.parent().unwrap_or(&self.scopes_dir))?;
        ensure_dir_0700(&self.scopes_dir)?;

        let plaintext = Zeroizing::new(
            serde_json::to_vec(payload)
                .map_err(|e| AegisError::general(format!("failed to serialize vault: {e}")))?,
        );
        let env = encrypt_vault(scope, passphrase, &plaintext)?;
        let bytes = serde_json::to_vec_pretty(&env)
            .map_err(|e| AegisError::general(format!("failed to serialize envelope: {e}")))?;

        let dest = self.scope_path(scope);
        let tmp = self
            .scopes_dir
            .join(format!(".{scope}.aegis.tmp.{}", random_hex(8)));

        write_file_atomic_sync(&tmp, &bytes, 0o600)?;
        fs::rename(&tmp, &dest)?;
        sync_dir(&self.scopes_dir);
        Ok(())
    }

    pub fn delete_scope(&self, scope: &str) -> Result<()> {
        let _lock = self.acquire_lock(scope)?;
        let path = self.scope_path(scope);
        if !path.exists() {
            return Err(AegisError::not_found(format!(
                "scope \"{scope}\" does not exist"
            )));
        }
        fs::remove_file(&path)?;
        let _ = fs::remove_file(self.lock_path(scope));
        Ok(())
    }

    /// Issue a real ECDSA P-256 client cert and append ONLY the public cert + metadata
    /// into `vault.certs`. Returns both the stored `CertRecord` and the transient
    /// `GeneratedClient` (holding the private key for writing to `-o <output_dir>`).
    pub fn issue_cert(
        &self,
        vault: &mut VaultPayload,
        username: &str,
        groups: Vec<String>,
        days: Option<u32>,
        note: Option<String>,
    ) -> Result<(CertRecord, GeneratedClient)> {
        let ttl = days.unwrap_or(vault.defaults.cert_ttl_days);
        let mut existing_serials: Vec<String> =
            vault.certs.iter().map(|c| c.serial_hex.clone()).collect();
        existing_serials.push(vault.ca.serial_hex.clone());

        let generated = pki::issue_client_cert(
            &vault.ca.cert_pem,
            &vault.ca.key_pem,
            &vault.scope,
            username,
            &groups,
            ttl,
            &existing_serials,
        )?;

        let record = CertRecord {
            serial_hex: generated.serial_hex.clone(),
            username: username.to_string(),
            groups,
            issued_at: Utc::now(),
            not_before: generated.not_before,
            not_after: generated.not_after,
            fingerprint_sha256: generated.fingerprint_sha256.clone(),
            cert_pem: generated.cert_pem.clone(),
            note,
            revoked: None,
        };
        vault.certs.push(record.clone());
        Ok((record, generated))
    }

    /// Generate a freshly signed X.509 v2 CRL (PEM) for `vault`.
    pub fn generate_crl_pem(vault: &VaultPayload) -> Result<String> {
        let entries: Vec<RevokedEntry<'_>> = vault
            .certs
            .iter()
            .filter_map(|c| {
                c.revoked.as_ref().map(|rev| RevokedEntry {
                    serial_hex: c.serial_hex.as_str(),
                    revoked_at: rev.revoked_at,
                    reason: rev.reason.as_str(),
                })
            })
            .collect();

        pki::generate_crl_pem(
            &vault.ca.cert_pem,
            &vault.ca.key_pem,
            vault.crl_number,
            vault.defaults.crl_ttl_days,
            &entries,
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
    write_file_atomic_sync(path, data, mode)
}

fn write_file_atomic_sync(path: &Path, data: &[u8], mode: u32) -> Result<()> {
    let mut opts = OpenOptions::new();
    opts.create(true).write(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(mode);
    }
    #[cfg(not(unix))]
    let _ = mode;

    let mut file = opts.open(path)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(mode))?;
    }
    file.write_all(data)?;
    file.sync_all()?;
    Ok(())
}

fn sync_dir(dir: &Path) {
    #[cfg(unix)]
    if let Ok(f) = File::open(dir) {
        let _ = f.sync_all();
    }
    #[cfg(not(unix))]
    let _ = dir;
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

fn random_hex(num_bytes: usize) -> String {
    let mut buf = vec![0u8; num_bytes];
    rand::rngs::OsRng.fill_bytes(&mut buf);
    hex::encode(buf)
}
