use std::{
    env, fs,
    io::{self, Write},
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
    time::{SystemTime, UNIX_EPOCH},
};

use serde::{Deserialize, Serialize};

use crate::ui::ThemeChoice;

/// Single predefined server-level config directory (set at install time, never per-user `$HOME`).
pub const DEFAULT_CONFIG_DIR: &str = "/etc/aegis";
pub const CONFIG_FILE_NAME: &str = "cli.json";

static TMP_SEQ: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct CliConfig {
    pub theme: String,
}

impl Default for CliConfig {
    fn default() -> Self {
        Self {
            theme: ThemeChoice::Adaptive.config_name().to_string(),
        }
    }
}

/// Where the theme is kept: `--config-dir`, `$AEGIS_CONFIG_DIR` or `/etc/aegis`.
/// Only reads; the folder is made when a theme is saved.
pub fn resolve_config_dir(cli_override: Option<&Path>) -> PathBuf {
    if let Some(dir) = cli_override {
        return dir.to_path_buf();
    }
    env::var_os("AEGIS_CONFIG_DIR")
        .filter(|d| !d.is_empty())
        .map_or_else(|| DEFAULT_CONFIG_DIR.into(), PathBuf::from)
}

pub fn config_path(config_dir: &Path) -> PathBuf {
    config_dir.join(CONFIG_FILE_NAME)
}

/// Load the saved server-level theme preference. Never fails startup: missing, unreadable, or
/// corrupt files safely default to `ThemeChoice::Adaptive`.
pub fn load_theme(config_dir: &Path) -> ThemeChoice {
    let path = config_path(config_dir);
    let Ok(bytes) = fs::read(&path) else {
        return ThemeChoice::Adaptive;
    };
    let Ok(cfg) = serde_json::from_slice::<CliConfig>(&bytes) else {
        return ThemeChoice::Adaptive;
    };
    ThemeChoice::from_name(&cfg.theme).unwrap_or(ThemeChoice::Adaptive)
}

/// Atomically persist the server-level theme preference to `<config_dir>/cli.json`.
/// Uses `O_CREAT | O_EXCL` on a unique temp file (never follows symlinks), `fchmod` to `0644`,
/// `sync_all`, and atomic `rename` with cleanup on any failure.
pub fn save_theme(config_dir: &Path, theme: ThemeChoice) -> io::Result<PathBuf> {
    fs::create_dir_all(config_dir)?;
    let target = config_path(config_dir);
    let cfg = CliConfig {
        theme: theme.config_name().to_string(),
    };
    let mut json = serde_json::to_string_pretty(&cfg)
        .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))?;
    json.push('\n');

    let (mut file, tmp) = create_unique_tmp(config_dir)?;
    let write_res = (|| -> io::Result<()> {
        file.write_all(json.as_bytes())?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            file.set_permissions(fs::Permissions::from_mode(0o644))?;
        }
        file.sync_all()?;
        Ok(())
    })();
    drop(file);

    if let Err(err) = write_res {
        let _ = fs::remove_file(&tmp);
        return Err(err);
    }
    if let Err(err) = fs::rename(&tmp, &target) {
        let _ = fs::remove_file(&tmp);
        return Err(err);
    }
    Ok(target)
}

fn create_unique_tmp(config_dir: &Path) -> io::Result<(fs::File, PathBuf)> {
    let pid = std::process::id();
    for _ in 0..16 {
        let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let tmp = config_dir.join(format!(".{CONFIG_FILE_NAME}.tmp.{pid}.{seq}.{nanos}"));
        let mut opts = fs::OpenOptions::new();
        opts.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o644);
        }
        match opts.open(&tmp) {
            Ok(f) => return Ok((f, tmp)),
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e),
        }
    }
    Err(io::Error::new(
        io::ErrorKind::AlreadyExists,
        "could not create unique temp file for cli.json",
    ))
}

#[cfg(test)]
pub struct TempDirGuard(pub PathBuf);

#[cfg(test)]
impl TempDirGuard {
    pub fn new(prefix: &str) -> Self {
        let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir = env::temp_dir().join(format!("{prefix}-{}-{seq}-{nanos}", std::process::id()));
        let _ = fs::create_dir_all(&dir);
        Self(dir)
    }
}

#[cfg(test)]
impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn save_and_load_theme_roundtrip_and_corrupt_fallback() {
        let guard = TempDirGuard::new("aui-cfg");
        let dir = &guard.0;

        // Missing file -> Adaptive
        assert_eq!(load_theme(dir), ThemeChoice::Adaptive);

        // Roundtrip every valid theme
        for name in [
            "adaptive",
            "default",
            "terminal",
            "catppuccin",
            "gruvbox",
            "nord",
            "tokyo-night",
            "solarized",
        ] {
            let t = ThemeChoice::from_name(name).unwrap();
            let path = save_theme(dir, t).unwrap();
            assert_eq!(path, dir.join(CONFIG_FILE_NAME));
            assert_eq!(load_theme(dir), t);
        }

        // Trimmed hand-edited theme name -> works cleanly
        fs::write(config_path(dir), br#"{"theme":"  nord  "}"#).unwrap();
        assert_eq!(load_theme(dir), ThemeChoice::from_name("nord").unwrap());

        // Corrupt JSON -> safe fallback to Adaptive
        fs::write(config_path(dir), b"{not valid json").unwrap();
        assert_eq!(load_theme(dir), ThemeChoice::Adaptive);

        // Unknown theme name -> safe fallback to Adaptive
        fs::write(config_path(dir), br#"{"theme":"nonexistent"}"#).unwrap();
        assert_eq!(load_theme(dir), ThemeChoice::Adaptive);
    }

    #[test]
    fn resolve_config_dir_is_read_only_for_missing_override() {
        let guard = TempDirGuard::new("aui-ro");
        let nonexistent = guard.0.join("does-not-exist");
        let resolved = resolve_config_dir(Some(&nonexistent));
        assert_eq!(resolved, nonexistent);
        assert!(!nonexistent.exists());
    }
}
