use std::fs;
use std::io::{self, BufRead, BufReader, Write};
use std::path::PathBuf;

use rand::Rng;
use zeroize::Zeroizing;

use crate::error::{AegisError, Result};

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
            (None, Some(fd_num)) => Ok(Self::Fd(fd_num)),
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
    let contents = Zeroizing::new(fs::read_to_string(path).map_err(|e| {
        AegisError::general(format!(
            "failed to read passphrase file {}: {e}",
            path.display()
        ))
    })?);
    Ok(Zeroizing::new(
        contents
            .lines()
            .next()
            .unwrap_or("")
            .trim_end_matches(&['\r', '\n'][..])
            .to_string(),
    ))
}

#[cfg(unix)]
fn read_first_line_fd(fd: i32) -> Result<Zeroizing<String>> {
    use std::os::unix::io::FromRawFd;
    if fd < 0 {
        return Err(AegisError::validation(format!(
            "invalid file descriptor: {fd}"
        )));
    }
    // SAFETY: Caller explicitly provided an open file descriptor via --passphrase-fd.
    // We avoid closing stdin (0) so interactive prompts later still work if needed.
    let file = unsafe { fs::File::from_raw_fd(fd) };
    let mut reader = BufReader::new(&file);
    let mut line = Zeroizing::new(String::new());
    let res = reader.read_line(&mut line);
    if fd == 0 {
        std::mem::forget(file);
    }
    res.map_err(|e| AegisError::general(format!("failed to read passphrase from fd {fd}: {e}")))?;
    Ok(Zeroizing::new(
        line.trim_end_matches(&['\r', '\n'][..]).to_string(),
    ))
}

#[cfg(not(unix))]
fn read_first_line_fd(_fd: i32) -> Result<Zeroizing<String>> {
    Err(AegisError::general(
        "--passphrase-fd is only supported on Unix platforms",
    ))
}

const WORDS: &[&str] = &[
    "amber", "anchor", "aspen", "atlas", "basalt", "beacon", "birch", "bison", "canyon", "cedar",
    "cipher", "cobalt", "comet", "copper", "coral", "crest", "cypress", "delta", "drift", "dune",
    "ember", "falcon", "fern", "fjord", "flint", "frost", "garnet", "glacier", "granite", "harbor",
    "hazel", "horizon", "indigo", "ivory", "jasper", "juniper", "kestrel", "lagoon", "larch",
    "laurel", "lichen", "lynx", "maple", "marble", "meadow", "mesa", "mistral", "moss", "nebula",
    "north", "obsidian", "ochre", "olive", "onyx", "orchid", "osprey", "pebble", "phoenix", "pine",
    "plover", "quartz", "raven", "redwood", "ridge", "river", "rowan", "saffron", "sage", "sequoia",
    "shale", "sierra", "slate", "solstice", "spruce", "starling", "summit", "swift", "thistle",
    "timber", "topaz", "tundra", "umbra", "vale", "velvet", "verbena", "vortex", "walnut", "willow",
    "wren", "zenith", "zephyr",
];

/// Generate a high-entropy one-time PKCS#12 import passphrase using OS CSPRNG.
pub fn generate_p12_passphrase() -> Zeroizing<String> {
    let mut rng = rand::rngs::OsRng;
    let w1 = WORDS[rng.gen_range(0..WORDS.len())];
    let w2 = WORDS[rng.gen_range(0..WORDS.len())];
    let w3 = WORDS[rng.gen_range(0..WORDS.len())];
    let w4 = WORDS[rng.gen_range(0..WORDS.len())];
    let num: u8 = rng.gen_range(10..100);
    Zeroizing::new(format!("{w1}-{w2}-{w3}-{w4}-{num}"))
}
