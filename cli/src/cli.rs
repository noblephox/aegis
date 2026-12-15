use std::path::PathBuf;

use clap::{Args, Parser, Subcommand, ValueEnum};

#[derive(Debug, Parser)]
#[command(
    name = "aegis",
    version,
    about = "Local encrypted mTLS CA with group-based client certificates for Caddy",
    long_about = "Aegis manages passphrase-encrypted mTLS scopes, issues user certificates with\n\
                  embedded group memberships, revokes certificates via signed CRLs, and exports\n\
                  public verification bundles for caddy-aegis.",
    propagate_version = true
)]
pub struct Cli {
    /// Vault root directory [default: ~/.aegis]
    #[arg(long, env = "AEGIS_HOME", global = true, value_name = "DIR")]
    pub home: Option<PathBuf>,

    /// Output machine-readable JSON to stdout
    #[arg(long, global = true)]
    pub json: bool,

    /// Disable ANSI colors and icons
    #[arg(long, global = true)]
    pub no_color: bool,

    /// Read scope passphrase from first line of file
    #[arg(long, global = true, value_name = "PATH")]
    pub passphrase_file: Option<PathBuf>,

    /// Read scope passphrase from an open file descriptor
    #[arg(long, global = true, value_name = "FD")]
    pub passphrase_fd: Option<i32>,

    /// Suppress decorative output
    #[arg(short, long, global = true)]
    pub quiet: bool,

    #[command(subcommand)]
    pub command: Command,
}

#[derive(Debug, Subcommand)]
pub enum Command {
    /// Manage encrypted CA scopes (init, list, info, export, passwd, delete)
    Scope {
        #[command(subcommand)]
        command: ScopeCommand,
    },

    /// Issue a new client certificate with optional group memberships
    New(NewArgs),

    /// List scopes (no --scope) or certificates inside a scope
    List(ListArgs),

    /// Inspect a certificate file (offline) or a certificate serial in a scope
    Inspect(InspectArgs),

    /// Revoke a certificate by serial or all active certificates for a username
    Revoke(RevokeArgs),

    /// Export public Caddy verification bundle (ca.pem + crl.pem) [alias: scope export]
    Export(ExportArgs),

    /// Verify a client certificate against a scope's CA, CRL, and optional groups
    Verify(VerifyArgs),
}

#[derive(Debug, Subcommand)]
pub enum ScopeCommand {
    /// Initialize a new passphrase-encrypted scope and Root CA
    Init {
        /// Scope name (e.g. prod, staging, homelab)
        scope: String,

        /// Root CA validity in days
        #[arg(long, default_value_t = 3650)]
        ca_days: u32,

        /// Default client certificate lifetime in days
        #[arg(long, default_value_t = 90)]
        default_ttl: u32,

        /// Default CRL nextUpdate window in days
        #[arg(long, default_value_t = 365)]
        crl_days: u32,
    },

    /// List all scope names (no passphrase required)
    List,

    /// Display CA details, cert counts, and CRL status for a scope
    Info {
        #[arg(short, long)]
        scope: String,
    },

    /// Export public Caddy verification bundle (ca.pem + crl.pem)
    Export(ExportArgs),

    /// Change a scope's encryption passphrase
    Passwd {
        #[arg(short, long)]
        scope: String,
    },

    /// Permanently delete a scope vault
    Delete {
        #[arg(short, long)]
        scope: String,

        /// Skip confirmation prompt
        #[arg(long)]
        yes: bool,
    },
}

#[derive(Debug, Clone, Copy, ValueEnum)]
pub enum BundleFormat {
    All,
    P12,
    Pem,
}

#[derive(Debug, Args)]
pub struct NewArgs {
    /// Scope to issue the certificate under
    #[arg(short, long)]
    pub scope: String,

    /// Username embedded in certificate CN and SAN
    #[arg(short, long)]
    pub username: String,

    /// Comma-separated or repeated group memberships (e.g. --groups admin,ops)
    #[arg(short, long, value_name = "GROUPS")]
    pub groups: Vec<String>,

    /// Output directory [default: ./<scope>-<username>]
    #[arg(short, long, value_name = "DIR")]
    pub output: Option<PathBuf>,

    /// Certificate lifetime in days [default: scope default]
    #[arg(long)]
    pub days: Option<u32>,

    /// Output bundle format
    #[arg(long, value_enum, default_value_t = BundleFormat::All)]
    pub format: BundleFormat,

    /// Prompt interactively for a custom PKCS#12 import passphrase
    #[arg(long, conflicts_with = "no_p12_passphrase")]
    pub p12_prompt: bool,

    /// Create PKCS#12 with an empty passphrase (not recommended)
    #[arg(long, conflicts_with = "p12_prompt")]
    pub no_p12_passphrase: bool,

    /// Optional operator note (e.g. "MacBook Pro")
    #[arg(long)]
    pub note: Option<String>,

    /// Overwrite existing files in output directory
    #[arg(long)]
    pub force: bool,
}

#[derive(Debug, Clone, Copy, ValueEnum)]
pub enum StatusFilter {
    All,
    Active,
    Revoked,
    Expired,
}

#[derive(Debug, Args)]
pub struct ListArgs {
    /// Scope to unlock and list certificates from (omit to list scopes)
    #[arg(short, long)]
    pub scope: Option<String>,

    /// Filter certificates by status
    #[arg(long, value_enum, default_value_t = StatusFilter::All)]
    pub status: StatusFilter,

    /// Filter certificates by username
    #[arg(long)]
    pub user: Option<String>,

    /// Filter certificates by group membership
    #[arg(long)]
    pub group: Option<String>,
}

#[derive(Debug, Args)]
pub struct InspectArgs {
    /// Path to a .crt/.pem file (offline) or certificate serial / hex prefix
    pub target: String,

    /// Scope name (required when inspecting by serial)
    #[arg(short, long)]
    pub scope: Option<String>,
}

#[derive(Debug, Clone, Copy, ValueEnum)]
pub enum RevokeReason {
    Unspecified,
    KeyCompromise,
    AffiliationChanged,
    Superseded,
    Cessation,
}

impl RevokeReason {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Unspecified => "unspecified",
            Self::KeyCompromise => "key_compromise",
            Self::AffiliationChanged => "affiliation_changed",
            Self::Superseded => "superseded",
            Self::Cessation => "cessation_of_operation",
        }
    }
}

#[derive(Debug, Args)]
pub struct RevokeArgs {
    /// Target scope
    #[arg(short, long)]
    pub scope: String,

    /// Certificate serial (full 32-char hex or unique >=6-char prefix)
    #[arg(required_unless_present = "username", conflicts_with = "username")]
    pub serial: Option<String>,

    /// Revoke all active certificates belonging to this username
    #[arg(short, long, conflicts_with = "serial")]
    pub username: Option<String>,

    /// RFC 5280 revocation reason
    #[arg(long, value_enum, default_value_t = RevokeReason::Unspecified)]
    pub reason: RevokeReason,

    /// Immediately export updated crl.pem into this directory
    #[arg(short, long, value_name = "DIR")]
    pub output: Option<PathBuf>,

    /// Skip confirmation prompt when revoking by --username
    #[arg(long)]
    pub yes: bool,
}

#[derive(Debug, Args)]
pub struct ExportArgs {
    /// Target scope
    #[arg(short, long)]
    pub scope: String,

    /// Destination directory for ca.pem and crl.pem
    #[arg(short, long, value_name = "DIR")]
    pub output: PathBuf,

    /// Also write a ready-to-import aegis.caddy snippet
    #[arg(long)]
    pub caddy_snippet: bool,

    /// Server path referenced inside aegis.caddy
    #[arg(long, default_value = "/etc/aegis")]
    pub caddy_dir: String,

    /// Overwrite existing files in output directory
    #[arg(long)]
    pub force: bool,
}

#[derive(Debug, Args)]
pub struct VerifyArgs {
    /// Target scope
    #[arg(short, long)]
    pub scope: String,

    /// Path to client certificate (.crt/.pem)
    pub cert: PathBuf,

    /// Require at least one of these groups (repeatable or comma-separated)
    #[arg(long = "require-group", value_name = "GROUP")]
    pub require_groups: Vec<String>,
}
