use std::fmt;
use std::fs::{self, DirBuilder, File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};

use chrono::{DateTime, Utc};
use rand::RngCore;
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use zeroize::Zeroizing;

use crate::crypto::{decrypt_vault, encrypt_vault, VaultEnvelope};
use crate::error::{AegisError, Result};
use crate::pki::{self, GeneratedClient, RevokedEntry};

pub const VAULT_SCHEMA_VERSION: u32 = 1;

mod serde_zeroizing_string {
    use super::*;

    pub fn serialize<S: Serializer>(
        value: &Zeroizing<String>,
        serializer: S,
    ) -> std::result::Result<S::Ok, S::Error> {
        serializer.serialize_str(value.as_str())
    }

    pub fn deserialize<'de, D: Deserializer<'de>>(
        deserializer: D,
    ) -> std::result::Result<Zeroizing<String>, D::Error> {
        String::deserialize(deserializer).map(Zeroizing::new)
    }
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

#[derive(Clone, Serialize, Deserialize)]
pub struct CaRecord {
    pub algorithm: String,
    pub subject_cn: String,
    pub serial_hex: String,
    pub not_before: DateTime<Utc>,
    pub not_after: DateTime<Utc>,
    pub fingerprint_sha256: String,
    pub cert_pem: String,
    #[serde(with = "serde_zeroizing_string")]
    pub key_pem: Zeroizing<String>,
}

impl fmt::Debug for CaRecord {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("CaRecord")
            .field("algorithm", &self.algorithm)
            .field("subject_cn", &self.subject_cn)
            .field("serial_hex", &self.serial_hex)
            .field("not_before", &self.not_before)
            .field("not_after", &self.not_after)
            .field("fingerprint_sha256", &self.fingerprint_sha256)
            .field("key_pem", &"<redacted>")
            .finish()
    }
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

    fn lock_path(&self) -> PathBuf {
        self.scopes_dir.join(".lock")
    }

    /// Acquire the exclusive vault directory lock (`scopes/.lock`).
    /// Using a single shared lockfile avoids leaking scope names (including
    /// deleted scopes) in hidden dotfiles and eliminates flock+unlink races.
    pub fn acquire_lock(&self, scope: &str) -> Result<ScopeLock> {
        ensure_dir_0700(self.scopes_dir.parent().unwrap_or(&self.scopes_dir))?;
        ensure_dir_0700(&self.scopes_dir)?;
        let path = self.lock_path();
        let mut opts = OpenOptions::new();
        opts.create(true).read(true).write(true).truncate(false);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        let file = opts.open(&path)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = file.set_permissions(fs::Permissions::from_mode(0o600));
        }
        file.lock()
            .map_err(|e| AegisError::general(format!("failed to lock scope \"{scope}\": {e}")))?;
        Ok(ScopeLock { _file: file })
    }

    /// Acquire the vault lock only if `<scope>.aegis` already exists.
    pub fn acquire_lock_existing(&self, scope: &str) -> Result<ScopeLock> {
        if !self.scope_path(scope).exists() {
            return Err(
                AegisError::not_found(format!("scope \"{scope}\" does not exist")).with_hint(
                    format!("Create it first with `aegis scope init {scope}`."),
                ),
            );
        }
        self.acquire_lock(scope)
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
                key_pem: ca.key_pem,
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

        let raw = read_file_to_string_limited(&path, MAX_INPUT_FILE_BYTES)?;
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

        if payload.schema_version != VAULT_SCHEMA_VERSION {
            return Err(AegisError::general(format!(
                "unsupported vault schema version {} for scope \"{scope}\" (supported: {VAULT_SCHEMA_VERSION})",
                payload.schema_version
            )));
        }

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
        write_file_mode(&dest, &bytes, 0o600)?;
        Ok(())
    }

    /// Delete the scope vault while holding the caller's `ScopeLock`.
    /// Intentionally leaves the 0-byte `.lock` file in place to avoid the POSIX
    /// flock+unlink inode-swap race.
    pub fn delete_scope_unlocked(&self, scope: &str) -> Result<()> {
        let path = self.scope_path(scope);
        if !path.exists() {
            return Err(AegisError::not_found(format!(
                "scope \"{scope}\" does not exist"
            )));
        }
        fs::remove_file(&path)?;
        sync_dir(&self.scopes_dir);
        Ok(())
    }

    /// Issue a real ECDSA P-256 client cert and append ONLY the public cert + metadata
    /// into `vault.certs`. Returns `(CertRecord, GeneratedClient, effective_ttl_days)`.
    pub fn issue_cert(
        &self,
        vault: &mut VaultPayload,
        username: &str,
        groups: Vec<String>,
        days: Option<u32>,
        note: Option<String>,
    ) -> Result<(CertRecord, GeneratedClient, u32)> {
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
        Ok((record, generated, ttl))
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

    /// Render a reusable `aegis.caddy` snippet that can be safely `import`ed into
    /// any Caddyfile without colliding with its single `{ ... }` global options block.
    pub fn render_caddy_snippet(scope: &str, caddy_dir: &str) -> String {
        format!(
            "# Generated by `aegis export --scope {scope} --caddy-snippet`\n\
             # Place ca.pem and crl.pem in {caddy_dir}/ (owner root:caddy, mode 0640).\n\
             #\n\
             # Add this inside your Caddyfile's global options block `{{ ... }}`:\n\
             #   aegis {{\n\
             #       scope {scope}\n\
             #       ca_cert {caddy_dir}/ca.pem\n\
             #       crl {caddy_dir}/crl.pem\n\
             #       reload_interval 5s\n\
             #   }}\n\
             #\n\
             # Then import this file (`import /etc/caddy/aegis.caddy`) and protect any site:\n\
             #   example.com {{\n\
             #       import aegis              # any valid cert in scope\n\
             #       import aegis admin ops    # or restrict by groups\n\
             #       reverse_proxy 127.0.0.1:8080\n\
             #   }}\n\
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
        if fs::symlink_metadata(p).is_ok() {
            return Err(
                AegisError::already_exists(format!("output file already exists: {}", p.display()))
                    .with_hint("Re-run with --force to overwrite existing files."),
            );
        }
    }
    Ok(())
}

/// Atomically write `data` to `path` with exact Unix `mode` (`fchmod` on the open FD)
/// using an exclusive sibling temp file (`O_EXCL`), `sync_all`, atomic `rename`,
/// parent directory `fsync`, and automatic temp-file cleanup on failure.
/// Because replacement uses `rename`, symlinks at `path` are replaced rather than followed.
pub fn write_file_mode(path: &Path, data: &[u8], mode: u32) -> Result<()> {
    let parent = match path.parent() {
        Some(p) if !p.as_os_str().is_empty() => p,
        _ => Path::new("."),
    };
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("aegis");

    let mut tmp_path = None;
    let mut file = None;
    for _ in 0..16 {
        let candidate = parent.join(format!(".{file_name}.tmp.{}", random_hex(8)));
        let mut opts = OpenOptions::new();
        opts.create_new(true).write(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(mode);
        }
        match opts.open(&candidate) {
            Ok(f) => {
                tmp_path = Some(candidate);
                file = Some(f);
                break;
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e.into()),
        }
    }

    let tmp = tmp_path
        .ok_or_else(|| AegisError::general("failed to allocate unique temporary output file"))?;
    let mut f = file.expect("file initialized alongside tmp_path");

    let result: Result<()> = (|| {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            f.set_permissions(fs::Permissions::from_mode(mode))?;
        }
        #[cfg(not(unix))]
        let _ = mode;

        f.write_all(data)?;
        f.sync_all()?;
        drop(f);
        fs::rename(&tmp, path)?;
        sync_dir(parent);
        Ok(())
    })();

    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result
}

fn sync_dir(dir: &Path) {
    #[cfg(unix)]
    if let Ok(f) = File::open(dir) {
        let _ = f.sync_all();
    }
    #[cfg(not(unix))]
    let _ = dir;
}

/// Maximum size (16 MiB) allowed when reading vaults or X.509 PEM files from disk.
pub const MAX_INPUT_FILE_BYTES: u64 = 16 * 1024 * 1024;

/// Read a UTF-8 file from disk with a hard upper size limit to prevent memory exhaustion.
pub fn read_file_to_string_limited(path: &Path, max_bytes: u64) -> Result<String> {
    use std::io::Read;
    let file = File::open(path)?;
    let meta = file.metadata()?;
    if meta.len() > max_bytes {
        return Err(AegisError::general(format!(
            "file {} exceeds maximum allowed size ({max_bytes} bytes)",
            path.display()
        )));
    }
    let mut buf = String::new();
    let mut limited = file.take(max_bytes + 1);
    limited.read_to_string(&mut buf)?;
    if buf.len() as u64 > max_bytes {
        return Err(AegisError::general(format!(
            "file {} exceeds maximum allowed size ({max_bytes} bytes)",
            path.display()
        )));
    }
    Ok(buf)
}

/// Create `path` (and any missing parents) with mode `0700` at creation time on Unix.
pub fn ensure_dir_0700(path: &Path) -> Result<()> {
    if !path.exists() {
        let mut builder = DirBuilder::new();
        builder.recursive(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            builder.mode(0o700);
        }
        builder.create(path)?;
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

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn write_file_mode_replaces_symlink_without_following() {
        #[cfg(unix)]
        {
            use std::os::unix::fs::{symlink, PermissionsExt};
            let dir = TempDir::new().unwrap();
            let victim = dir.path().join("victim.txt");
            fs::write(&victim, b"untouched").unwrap();
            fs::set_permissions(&victim, fs::Permissions::from_mode(0o644)).unwrap();

            let link = dir.path().join("out.key");
            symlink(&victim, &link).unwrap();

            write_file_mode(&link, b"new-secret", 0o600).unwrap();

            // Victim must be completely untouched and still 0644!
            assert_eq!(fs::read(&victim).unwrap(), b"untouched");
            assert_eq!(
                fs::metadata(&victim).unwrap().permissions().mode() & 0o777,
                0o644
            );
            // Destination is now a regular 0600 file holding the new content.
            let meta = fs::symlink_metadata(&link).unwrap();
            assert!(meta.file_type().is_file());
            assert_eq!(meta.permissions().mode() & 0o777, 0o600);
            assert_eq!(fs::read(&link).unwrap(), b"new-secret");
        }
    }

    #[test]
    fn ca_record_debug_redacts_key() {
        let rec = CaRecord {
            algorithm: "ecdsa-p256".into(),
            subject_cn: "CA".into(),
            serial_hex: "11".into(),
            not_before: Utc::now(),
            not_after: Utc::now(),
            fingerprint_sha256: "aa".into(),
            cert_pem: "cert".into(),
            key_pem: Zeroizing::new("SUPER-SECRET-KEY-PEM".into()),
        };
        let dbg = format!("{rec:?}");
        assert!(!dbg.contains("SUPER-SECRET-KEY-PEM"));
        assert!(dbg.contains("<redacted>"));
    }
}
