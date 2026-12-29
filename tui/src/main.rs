//! `aegis-ui`: the full-screen terminal app for the Aegis daemon. Plain
//! commands for scripts are in `aegis`.

mod api;
mod config;
mod files;
mod http;
mod model;
mod modules;
mod time;
mod ui;
mod worker;

use std::{env, io::IsTerminal, path::PathBuf, process};

use ui::ThemeChoice;

/// The release it was built for, e.g. `v2.3.0`.
pub const VERSION: &str = match option_env!("AEGIS_UI_VERSION") {
    Some(v) if !v.is_empty() => v,
    _ => env!("CARGO_PKG_VERSION"),
};

const DEFAULT_SOCKET: &str = "/run/aegis/aegis.sock";

const HELP: &str = "\
Manage users, projects, groups and modules of this Aegis server on one screen.

Usage: sudo aegis-ui [options]

Options:
  --socket <path>      Socket of the Aegis daemon (default /run/aegis/aegis.sock,
                       or $AEGIS_SOCKET)
  --theme <name>       adaptive, default, terminal, catppuccin, gruvbox, nord,
                       tokyo-night or solarized
  --config-dir <path>  Where the chosen theme is kept (default /etc/aegis, or
                       $AEGIS_CONFIG_DIR)
  -h, --help           Show this
  -V, --version        Show the version

Modules are installed with the aegis command: $AEGIS_BIN, or aegis next to
this program or on the PATH.

For scripts, use the plain commands: aegis --help";

#[derive(Debug, Default, PartialEq, Eq)]
struct Options {
    socket: Option<PathBuf>,
    theme: Option<ThemeChoice>,
    config_dir: Option<PathBuf>,
}

#[derive(Debug, PartialEq, Eq)]
enum Command {
    Help,
    Version,
    Run(Options),
}

fn parse_args(args: &[String]) -> Result<Command, String> {
    let mut opts = Options::default();
    let mut args = args.iter();
    while let Some(arg) = args.next() {
        let (name, inline) = match arg.split_once('=') {
            Some((n, v)) if n.starts_with("--") => (n, Some(v.to_string())),
            _ => (arg.as_str(), None),
        };
        match name {
            "-h" | "--help" if inline.is_none() => return Ok(Command::Help),
            "-V" | "--version" if inline.is_none() => return Ok(Command::Version),
            "--socket" | "--theme" | "--config-dir" => {
                let value = inline
                    .or_else(|| args.next().filter(|v| !v.starts_with('-')).cloned())
                    .map(|v| v.trim().to_string())
                    .filter(|v| !v.is_empty())
                    .ok_or_else(|| format!("{name} needs a value"))?;
                match name {
                    "--socket" => opts.socket = Some(value.into()),
                    "--config-dir" => opts.config_dir = Some(value.into()),
                    _ => {
                        opts.theme = Some(ThemeChoice::from_name(&value).ok_or_else(|| {
                            format!("unknown theme '{value}'; see aegis-ui --help")
                        })?);
                    }
                }
            }
            _ if arg.starts_with('-') => {
                return Err(format!("unknown option '{arg}'; see aegis-ui --help"));
            }
            _ => {
                return Err(format!(
                    "aegis-ui takes no commands. For '{arg}', use the plain command: sudo aegis {arg}"
                ));
            }
        }
    }
    Ok(Command::Run(opts))
}

fn run(opts: Options) -> Result<(), String> {
    if !std::io::stdin().is_terminal() || !std::io::stdout().is_terminal() {
        return Err("this needs a terminal; for scripts, use the aegis command".to_string());
    }
    let socket = opts
        .socket
        .or_else(|| {
            env::var_os("AEGIS_SOCKET")
                .filter(|s| !s.is_empty())
                .map(Into::into)
        })
        .unwrap_or_else(|| DEFAULT_SOCKET.into());
    let config_dir = config::resolve_config_dir(opts.config_dir.as_deref());
    let theme = opts
        .theme
        .unwrap_or_else(|| config::load_theme(&config_dir));
    ui::run(theme, config_dir, socket).map_err(|e| e.to_string())
}

fn main() {
    let args: Vec<String> = env::args().skip(1).collect();
    let result = parse_args(&args).and_then(|cmd| match cmd {
        Command::Help => {
            println!("{HELP}");
            Ok(())
        }
        Command::Version => {
            println!("aegis-ui {VERSION}");
            Ok(())
        }
        Command::Run(opts) => run(opts),
    });
    if let Err(err) = result {
        eprintln!("error: {err}");
        process::exit(1);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse(args: &[&str]) -> Result<Command, String> {
        parse_args(&args.iter().map(ToString::to_string).collect::<Vec<_>>())
    }

    #[test]
    fn arguments() {
        assert_eq!(parse(&["--help"]), Ok(Command::Help));
        assert_eq!(parse(&["-V"]), Ok(Command::Version));
        assert_eq!(parse(&[]), Ok(Command::Run(Options::default())));
        assert_eq!(
            parse(&["--theme=nord", "--config-dir", "/tmp/a", "--socket", "/s"]),
            Ok(Command::Run(Options {
                socket: Some("/s".into()),
                theme: ThemeChoice::from_name("nord"),
                config_dir: Some("/tmp/a".into()),
            }))
        );
        for wrong in [
            &["--socket"][..],
            &["--socket", "--theme"],
            &["--socket="],
            &["--theme", "pink"],
            &["--json"],
            &["--help=1"],
        ] {
            assert!(parse(wrong).is_err(), "accepted {wrong:?}");
        }
        assert!(parse(&["users"]).unwrap_err().contains("sudo aegis users"));
    }
}
