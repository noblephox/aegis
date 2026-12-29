//! Modules (web panel, SSO portal, ...) are installed by the `aegis` command,
//! which runs here as a child process.

use std::{
    env,
    ffi::OsString,
    io::{BufRead, BufReader, Read},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    thread,
    time::{Duration, Instant},
};

use crate::model::{Module, ModuleList};

const LIST_TIMEOUT: Duration = Duration::from_secs(30);

/// `AEGIS_BIN`, else `aegis` next to this program, else the one on PATH.
fn aegis_binary() -> OsString {
    if let Some(bin) = env::var_os("AEGIS_BIN").filter(|b| !b.is_empty()) {
        return bin;
    }
    env::current_exe()
        .ok()
        .map(|exe| exe.with_file_name("aegis"))
        .filter(|p| p.is_file())
        .map_or_else(|| "aegis".into(), PathBuf::into_os_string)
}

fn spawn(args: &[String], socket: &Path) -> Result<Child, String> {
    let bin = aegis_binary();
    Command::new(&bin)
        .args(args)
        .arg("--socket")
        .arg(socket)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| {
            format!(
                "cannot run {}: {e}. Set AEGIS_BIN to the aegis command",
                bin.to_string_lossy()
            )
        })
}

pub fn list(socket: &Path) -> Result<Vec<Module>, String> {
    let args = ["modules", "list", "--json"].map(String::from);
    let mut child = spawn(&args, socket)?;
    let slurp = |mut r: Box<dyn Read + Send>| {
        thread::spawn(move || {
            let mut out = Vec::new();
            let _ = r.read_to_end(&mut out);
            out
        })
    };
    let out = slurp(Box::new(child.stdout.take().ok_or("no output")?));
    let err = slurp(Box::new(child.stderr.take().ok_or("no output")?));
    let end = Instant::now() + LIST_TIMEOUT;
    let status = loop {
        if let Some(status) = child.try_wait().map_err(|e| e.to_string())? {
            break status;
        }
        if Instant::now() > end {
            let _ = child.kill();
            let _ = child.wait();
            return Err("'aegis modules list' did not finish in time".to_string());
        }
        thread::sleep(Duration::from_millis(20));
    };
    let out = out.join().unwrap_or_default();
    if !status.success() {
        let err = err.join().unwrap_or_default();
        return Err(failure(
            &String::from_utf8_lossy(&err)
                .lines()
                .map(clean)
                .collect::<Vec<_>>(),
        ));
    }
    parse_list(&out)
}

fn parse_list(raw: &[u8]) -> Result<Vec<Module>, String> {
    serde_json::from_slice::<ModuleList>(raw)
        .map(|l| l.modules)
        .map_err(|e| format!("'aegis modules list' gave something else than a list ({e})"))
}

/// Runs `aegis modules ...`, handing over every line it prints.
pub fn run(
    args: &[String],
    socket: &Path,
    line: impl Fn(String) + Send + Clone + 'static,
) -> Result<(), String> {
    let mut child = spawn(args, socket)?;
    let forward = |r: Box<dyn Read + Send>| {
        let line = line.clone();
        thread::spawn(move || {
            let mut seen = Vec::new();
            for raw in BufReader::new(r).split(b'\n').map_while(Result::ok) {
                let text = clean(&String::from_utf8_lossy(&raw));
                if !text.is_empty() {
                    line(text.clone());
                    seen.push(text);
                }
            }
            seen
        })
    };
    let out = forward(Box::new(child.stdout.take().ok_or("no output")?));
    let err = forward(Box::new(child.stderr.take().ok_or("no output")?));
    let status = child.wait().map_err(|e| e.to_string())?;
    let _ = out.join();
    let err = err.join().unwrap_or_default();
    if status.success() {
        Ok(())
    } else {
        Err(failure(&err))
    }
}

/// The reason in what a failed command printed: from its `error:` line on.
fn failure(lines: &[String]) -> String {
    let lines: Vec<&str> = lines
        .iter()
        .map(String::as_str)
        .filter(|l| !l.is_empty())
        .collect();
    let start = lines
        .iter()
        .rposition(|l| l.to_ascii_lowercase().starts_with("error:"));
    match (start, lines.last()) {
        (Some(i), _) => lines[i..].join(" ")["error:".len()..].trim().to_string(),
        (None, Some(last)) => (*last).to_string(),
        (None, None) => "it failed without saying why".to_string(),
    }
}

/// A line without color codes and other control characters; of a line that
/// was redrawn with carriage returns, its last state.
fn clean(line: &str) -> String {
    let line = line.trim_end();
    let line = line.rsplit('\r').next().unwrap_or(line);
    let mut out = String::new();
    let mut chars = line.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\u{1b}' {
            if chars.next_if_eq(&'[').is_some() {
                while chars.next().is_some_and(|c| !('@'..='~').contains(&c)) {}
            }
        } else if c == '\t' {
            out.push(' ');
        } else if !c.is_control() {
            out.push(c);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_list() {
        let list = parse_list(
            br#"{"modules":[{"id":"core","state":"running","version":"v2.2.2"},
                {"id":"panel","name":"Web panel","state":"not_installed","port":0},
                {"id":"tunnel","state":"unavailable","detail":"later"}]}"#,
        )
        .unwrap();
        assert!(list[0].is_core() && list[0].is_installed());
        assert!(!list[1].is_installed() && !list[1].is_unavailable());
        assert!(list[2].is_unavailable() && !list[2].is_installed());
        assert!(parse_list(br#"{"modules":null}"#).unwrap().is_empty());
        assert!(parse_list(b"Usage: aegis").is_err());
    }

    #[test]
    fn finds_the_reason_of_a_failure() {
        let f = |l: &[&str]| failure(&l.iter().map(ToString::to_string).collect::<Vec<_>>());
        assert_eq!(
            f(&["==> Downloading", "Error: no docker", "try again"]),
            "no docker try again"
        );
        assert_eq!(f(&["boom", ""]), "boom");
        assert_eq!(f(&[]), "it failed without saying why");
    }

    #[test]
    fn cleans_lines() {
        assert_eq!(clean("\u{1b}[32m==>\u{1b}[0m ok\u{7}\r"), "==> ok");
        assert_eq!(clean("10%\r50%\r100%"), "100%");
        assert_eq!(clean("a\tb"), "a b");
    }
}
