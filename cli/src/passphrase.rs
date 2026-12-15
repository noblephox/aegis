use std::fs;
use std::io::{self, Read, Write};
use std::path::PathBuf;

use rand::Rng;
use zeroize::Zeroizing;

use crate::error::{AegisError, Result};

const MAX_PASSPHRASE_BYTES: usize = 4096;

#[derive(Debug, Clone)]
pub enum PassphraseSource {
    Interactive,
    File(PathBuf),
    Fd(i32),
}

impl PassphraseSource {
    pub fn from_args(file: Option<PathBuf>, fd: Option<i32>) -> Result<Self> {
        match (file, fd) {
            (Some(_), Some(_)) => Err(AegisError::validation(
                "cannot specify both --passphrase-file and --passphrase-fd",
            )),
            (Some(path), None) => Ok(Self::File(path)),
            (None, Some(fd_num)) => {
                if fd_num < 0 || fd_num == 1 || fd_num == 2 {
                    return Err(AegisError::validation(format!(
                        "invalid --passphrase-fd {fd_num}: must be 0 (stdin) or an open input fd >= 3"
                    )));
                }
                Ok(Self::Fd(fd_num))
            }
            (None, None) => Ok(Self::Interactive),
        }
    }

    pub fn read_existing(&self, prompt: &str) -> Result<Zeroizing<String>> {
        match self {
            Self::Interactive => prompt_hidden(prompt),
            Self::File(path) => read_first_line_file(path),
            Self::Fd(fd) => read_first_line_fd(*fd),
        }
    }

    pub fn read_new_confirmed(
        &self,
        prompt: &str,
        confirm_prompt: &str,
    ) -> Result<Zeroizing<String>> {
        match self {
            Self::Interactive => {
                let first = prompt_hidden(prompt)?;
                if first.is_empty() {
                    return Err(AegisError::validation("passphrase cannot be empty"));
                }
                if first.chars().count() < 12 {
                    eprintln!(
                        "  warning: short passphrase (< 12 characters); consider a longer passphrase for a Root CA vault"
                    );
                }
                let second = prompt_hidden(confirm_prompt)?;
                if *first != *second {
                    return Err(AegisError::validation("passphrases do not match"));
                }
                Ok(first)
            }
            Self::File(path) => {
                let pass = read_first_line_file(path)?;
                if pass.is_empty() {
                    return Err(AegisError::validation("passphrase in file cannot be empty"));
                }
                Ok(pass)
            }
            Self::Fd(fd) => {
                let pass = read_first_line_fd(*fd)?;
                if pass.is_empty() {
                    return Err(AegisError::validation("passphrase from fd cannot be empty"));
                }
                Ok(pass)
            }
        }
    }
}

pub fn prompt_hidden(prompt: &str) -> Result<Zeroizing<String>> {
    eprint!("{prompt}");
    io::stderr().flush()?;
    let pass = rpassword::read_password().map_err(|e| {
        AegisError::general(format!("failed to read passphrase from terminal: {e}"))
            .with_hint("Use --passphrase-file or --passphrase-fd in non-interactive environments.")
    })?;
    Ok(Zeroizing::new(pass))
}

pub fn prompt_line(prompt: &str) -> Result<String> {
    eprint!("{prompt}");
    io::stderr().flush()?;
    let mut line = String::new();
    io::stdin().read_line(&mut line)?;
    Ok(line.trim().to_string())
}

fn read_first_line_file(path: &PathBuf) -> Result<Zeroizing<String>> {
    let mut file = fs::File::open(path).map_err(|e| {
        AegisError::general(format!(
            "failed to read passphrase file {}: {e}",
            path.display()
        ))
    })?;
    read_line_zeroized(&mut file, &format!("passphrase file {}", path.display()))
}

#[cfg(unix)]
fn read_first_line_fd(fd: i32) -> Result<Zeroizing<String>> {
    use std::mem::ManuallyDrop;
    use std::os::unix::io::FromRawFd;

    if fd < 0 || fd == 1 || fd == 2 {
        return Err(AegisError::validation(format!(
            "invalid --passphrase-fd {fd}: must be 0 (stdin) or an open input fd >= 3"
        )));
    }
    // SAFETY: Caller explicitly provided an open input fd via --passphrase-fd.
    // Wrapping in ManuallyDrop guarantees we never close caller-owned file descriptors.
    let mut file = ManuallyDrop::new(unsafe { fs::File::from_raw_fd(fd) });
    read_line_zeroized(&mut *file, &format!("fd {fd}"))
}

#[cfg(not(unix))]
fn read_first_line_fd(_fd: i32) -> Result<Zeroizing<String>> {
    Err(AegisError::general(
        "--passphrase-fd is only supported on Unix platforms",
    ))
}

/// Read a single line byte-by-byte into a `Zeroizing<Vec<u8>>` without buffering
/// past `\n` (avoids leaving passphrase bytes in an unzeroized `BufReader` buffer
/// and avoids over-reading a pipe).
fn read_line_zeroized<R: Read>(reader: &mut R, source_label: &str) -> Result<Zeroizing<String>> {
    let mut buf = Zeroizing::new(Vec::with_capacity(64));
    let mut byte = [0u8; 1];
    loop {
        match reader.read(&mut byte) {
            Ok(0) => break,
            Ok(_) => {
                if byte[0] == b'\n' {
                    break;
                }
                if buf.len() >= MAX_PASSPHRASE_BYTES {
                    return Err(AegisError::validation(format!(
                        "passphrase from {source_label} exceeds maximum length ({MAX_PASSPHRASE_BYTES} bytes)"
                    )));
                }
                buf.push(byte[0]);
            }
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            Err(e) => {
                return Err(AegisError::general(format!(
                    "failed to read passphrase from {source_label}: {e}"
                )));
            }
        }
    }
    if buf.last() == Some(&b'\r') {
        buf.pop();
    }
    // Validate UTF-8 while `buf` is still wrapped in `Zeroizing` so invalid bytes
    // are scrubbed on drop instead of escaping inside `FromUtf8Error`.
    let text = std::str::from_utf8(&buf).map_err(|_| {
        AegisError::validation(format!("passphrase from {source_label} is not valid UTF-8"))
    })?;
    Ok(Zeroizing::new(text.to_owned()))
}

/// 32-character unambiguous alphabet (Crockford-style: no 0/O/1/I).
/// 20 characters => 5 * 20 = 100 bits of entropy.
const P12_ALPHABET: &[u8; 32] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

/// Generate a 100-bit entropy one-time PKCS#12 import passphrase formatted as
/// 5 groups of 4 unambiguous alphanumeric characters (`XXXX-XXXX-XXXX-XXXX-XXXX`).
pub fn generate_p12_passphrase() -> Zeroizing<String> {
    let mut rng = rand::rngs::OsRng;
    let mut out = Zeroizing::new(String::with_capacity(24));
    for i in 0..20 {
        if i > 0 && i % 4 == 0 {
            out.push('-');
        }
        let idx = rng.gen_range(0..P12_ALPHABET.len());
        out.push(P12_ALPHABET[idx] as char);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn p12_passphrase_format_and_entropy() {
        let p = generate_p12_passphrase();
        assert_eq!(p.len(), 24); // 20 chars + 4 dashes
        let parts: Vec<&str> = p.split('-').collect();
        assert_eq!(parts.len(), 5);
        for part in parts {
            assert_eq!(part.len(), 4);
            assert!(part.bytes().all(|b| P12_ALPHABET.contains(&b)));
        }
        assert_ne!(*p, *generate_p12_passphrase());
    }

    #[test]
    fn rejects_stdout_stderr_fd() {
        assert!(PassphraseSource::from_args(None, Some(1)).is_err());
        assert!(PassphraseSource::from_args(None, Some(2)).is_err());
        assert!(PassphraseSource::from_args(None, Some(-1)).is_err());
        assert!(PassphraseSource::from_args(None, Some(0)).is_ok());
        assert!(PassphraseSource::from_args(None, Some(3)).is_ok());
    }

    #[test]
    fn read_line_zeroized_stops_at_newline() {
        let mut cursor = io::Cursor::new(b"first-line\r\nsecond-line\n");
        let first = read_line_zeroized(&mut cursor, "test").unwrap();
        assert_eq!(*first, "first-line");
        // Verify we did not over-read past the first newline.
        let mut rest = String::new();
        cursor.read_to_string(&mut rest).unwrap();
        assert_eq!(rest, "second-line\n");
    }
}
