//! Files with secrets: never over something that is already there, and only
//! readable by their owner.

use std::{
    env, fs,
    io::{self, Write},
    os::unix::fs::{OpenOptionsExt, PermissionsExt},
    path::{Path, PathBuf},
};

/// The path a person typed, `~` included.
pub fn typed_path(raw: &str) -> PathBuf {
    let raw = raw.trim();
    if let (Some(rest), Some(home)) = (raw.strip_prefix("~/"), env::var_os("HOME")) {
        return PathBuf::from(home).join(rest);
    }
    PathBuf::from(raw)
}

/// Where the file is for somebody who does not know our working directory.
pub fn shown(path: &Path) -> String {
    fs::canonicalize(path)
        .unwrap_or_else(|_| path.to_path_buf())
        .display()
        .to_string()
}

pub fn write_new(path: &Path, data: &[u8], mode: u32) -> Result<(), String> {
    let fail = |e: io::Error| format!("cannot write {}: {e}", path.display());
    let mut f = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(mode)
        .open(path)
        .map_err(|e| {
            if e.kind() == io::ErrorKind::AlreadyExists {
                taken(path)
            } else {
                fail(e)
            }
        })?;
    f.set_permissions(fs::Permissions::from_mode(mode))
        .and_then(|()| f.write_all(data))
        .and_then(|()| f.sync_all())
        .map_err(|e| {
            let _ = fs::remove_file(path);
            fail(e)
        })
}

fn taken(path: &Path) -> String {
    format!("{} already exists; choose another place", path.display())
}

fn is_taken(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok()
}

/// Checks before anything is asked of the daemon that `path` can be written.
pub fn check_new(path: &Path) -> Result<(), String> {
    if path.as_os_str().is_empty() || path.file_name().is_none() {
        return Err("Enter a file name".to_string());
    }
    if is_taken(path) {
        return Err(taken(path));
    }
    check_folder(match path.parent() {
        Some(p) if !p.as_os_str().is_empty() => p,
        _ => Path::new("."),
    })
}

fn check_folder(dir: &Path) -> Result<(), String> {
    let probe = dir.join(format!(".aegis-write-check-{}", std::process::id()));
    write_new(&probe, b"", 0o600)
        .map_err(|_| match fs::metadata(dir) {
            Ok(m) if m.is_dir() => format!("cannot write to {}", dir.display()),
            _ => format!("{} is not a folder", dir.display()),
        })
        .map(|()| {
            let _ = fs::remove_file(&probe);
        })
}

/// Where a certificate bundle goes. Its private key exists only in the
/// daemon's answer, so the place is checked before it is issued.
#[derive(Debug)]
pub struct Bundle {
    place: PathBuf,
    only_p12: bool,
    user: String,
}

pub struct Certificate<'a> {
    pub cert_pem: &'a str,
    pub key_pem: &'a str,
    pub ca_pem: &'a str,
    pub p12: &'a [u8],
}

impl Bundle {
    /// `place` is a folder, created if needed, or one `.p12` file.
    pub fn prepare(place: PathBuf, user: &str) -> Result<Self, String> {
        let only_p12 = place
            .extension()
            .is_some_and(|e| e.eq_ignore_ascii_case("p12"));
        let bundle = Self {
            place,
            only_p12,
            user: user.to_string(),
        };
        if bundle.place.as_os_str().is_empty() {
            return Err("Enter a folder".to_string());
        }
        if only_p12 {
            check_new(&bundle.place)?;
            return Ok(bundle);
        }
        if !bundle.place.exists() {
            let mut b = fs::DirBuilder::new();
            std::os::unix::fs::DirBuilderExt::mode(b.recursive(true), 0o700);
            b.create(&bundle.place)
                .map_err(|e| format!("cannot create {}: {e}", bundle.place.display()))?;
        }
        check_folder(&bundle.place)?;
        for ext in ["p12", "crt", "key"] {
            let p = bundle.file(ext);
            if is_taken(&p) {
                return Err(taken(&p));
            }
        }
        Ok(bundle)
    }

    fn file(&self, ext: &str) -> PathBuf {
        self.place.join(format!("{}.{ext}", self.user))
    }

    pub fn write(&self, c: &Certificate<'_>) -> Result<Vec<String>, String> {
        if self.only_p12 {
            write_new(&self.place, c.p12, 0o600)?;
            return Ok(vec![shown(&self.place)]);
        }
        let mut files = vec![
            (self.file("p12"), c.p12, 0o600),
            (self.file("crt"), c.cert_pem.as_bytes(), 0o644),
            (self.file("key"), c.key_pem.as_bytes(), 0o600),
        ];
        // Several users' bundles may share a folder, and with it the CA.
        let ca = self.place.join("ca.pem");
        match fs::read(&ca) {
            Ok(old) if old == c.ca_pem.as_bytes() => {}
            Ok(_) => files.push((self.file("ca.pem"), c.ca_pem.as_bytes(), 0o644)),
            Err(_) => files.push((ca, c.ca_pem.as_bytes(), 0o644)),
        }
        files
            .into_iter()
            .map(|(path, data, mode)| write_new(&path, data, mode).map(|()| shown(&path)))
            .collect()
    }
}

pub fn decode_base64(s: &str) -> Option<Vec<u8>> {
    let mut out = Vec::with_capacity(s.len() / 4 * 3);
    let (mut acc, mut bits) = (0u32, 0u32);
    let body = s.trim_end_matches('=');
    if !s.len().is_multiple_of(4) || s.len() - body.len() > 2 {
        return None;
    }
    for b in body.bytes() {
        let v = match b {
            b'A'..=b'Z' => b - b'A',
            b'a'..=b'z' => b - b'a' + 26,
            b'0'..=b'9' => b - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => return None,
        };
        acc = (acc << 6 | u32::from(v)) & 0xff_ffff;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((acc >> bits & 0xff) as u8);
        }
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::TempDirGuard;

    fn mode(p: &Path) -> u32 {
        fs::metadata(p).unwrap().permissions().mode() & 0o777
    }

    #[test]
    fn base64() {
        assert_eq!(decode_base64("aGVsbG8=").unwrap(), b"hello");
        assert_eq!(decode_base64("AP+/").unwrap(), [0, 0xff, 0xbf]);
        assert_eq!(decode_base64("").unwrap(), b"");
        assert!(decode_base64("a").is_none());
        assert!(decode_base64("a===").is_none());
        assert!(decode_base64("ab!=").is_none());
    }

    #[test]
    fn bundles_never_replace_files() {
        let dir = TempDirGuard::new("aui-files");
        let cert = |ca| Certificate {
            cert_pem: "CERT",
            key_pem: "KEY",
            ca_pem: ca,
            p12: b"P12",
        };
        let place = dir.0.join("new/alice");
        let files = Bundle::prepare(place.clone(), "alice")
            .unwrap()
            .write(&cert("CA"))
            .unwrap();
        assert_eq!(files.len(), 4);
        assert_eq!(mode(&place), 0o700);
        assert_eq!(mode(&place.join("alice.key")), 0o600);
        assert_eq!(mode(&place.join("alice.p12")), 0o600);
        assert_eq!(mode(&place.join("alice.crt")), 0o644);

        let err = Bundle::prepare(place.clone(), "alice").unwrap_err();
        assert!(err.contains("already exists"), "{err}");
        assert_eq!(fs::read(place.join("alice.key")).unwrap(), b"KEY");

        // Another user next to it, with the same CA and then with a new one.
        let bob = Bundle::prepare(place.clone(), "bob").unwrap();
        assert_eq!(bob.write(&cert("CA")).unwrap().len(), 3);
        let carol = Bundle::prepare(place.clone(), "carol").unwrap();
        carol.write(&cert("OTHER")).unwrap();
        assert_eq!(fs::read(place.join("ca.pem")).unwrap(), b"CA");
        assert_eq!(fs::read(place.join("carol.ca.pem")).unwrap(), b"OTHER");

        let one = dir.0.join("dave.p12");
        let b = Bundle::prepare(one.clone(), "dave").unwrap();
        assert_eq!(b.write(&cert("CA")).unwrap(), [shown(&one)]);
        assert!(Bundle::prepare(one, "dave").is_err());
        assert!(Bundle::prepare(dir.0.join("dave.p12/x"), "dave").is_err());
        assert!(check_new(&dir.0.join("no/such/file")).is_err());
        // Nothing is left of the checks.
        assert!(fs::read_dir(&dir.0).unwrap().all(|e| {
            !e.unwrap()
                .file_name()
                .to_string_lossy()
                .starts_with(".aegis")
        }));
    }
}
