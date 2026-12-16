mod cli;
mod crypto;
mod error;
mod passphrase;
mod pki;
mod ui;
mod validate;
mod vault;

use std::fs;
use std::path::{Path, PathBuf};
use std::process;

use chrono::Utc;
use clap::Parser;
use owo_colors::OwoColorize;
use zeroize::Zeroizing;

use crate::cli::{
    BundleFormat, Cli, Command, ExportArgs, InspectArgs, ListArgs, NewArgs, RevokeArgs,
    ScopeCommand, StatusFilter, VerifyArgs,
};
use crate::error::{AegisError, ExitCode, Result};
use crate::passphrase::{generate_p12_passphrase, prompt_hidden, prompt_line, PassphraseSource};
use crate::pki::{OID_AEGIS_GROUPS_STR, OID_AEGIS_SCOPE_STR};
use crate::ui::Ui;
use crate::validate::{
    normalize_caddy_dir, normalize_groups, validate_days, validate_group, validate_scope,
    validate_serial_query, validate_username,
};
use crate::vault::{
    check_output_conflicts, default_aegis_home, ensure_dir_0700, read_file_to_string_limited,
    resolve_serial, write_file_mode, RevocationRecord, VaultStore, MAX_INPUT_FILE_BYTES,
};

fn main() {
    let cli = Cli::parse();
    let ui = Ui::new(cli.no_color, cli.json, cli.quiet);

    let exit_code = match run(cli, &ui) {
        Ok(()) => 0,
        Err(err) => {
            if !err.silent {
                ui.print_error(&err);
            }
            err.code as i32
        }
    };
    if exit_code != 0 {
        process::exit(exit_code);
    }
}

fn run(cli: Cli, ui: &Ui) -> Result<()> {
    let home = match cli.home {
        Some(path) => path,
        None => default_aegis_home()?,
    };
    let store = VaultStore::new(&home);
    let pass_src = PassphraseSource::from_args(cli.passphrase_file, cli.passphrase_fd)?;

    match cli.command {
        Command::Scope { command } => match command {
            ScopeCommand::Init {
                scope,
                ca_days,
                default_ttl,
                crl_days,
            } => cmd_scope_init(&store, &pass_src, ui, &scope, ca_days, default_ttl, crl_days),
            ScopeCommand::List => cmd_scope_list(&store, ui),
            ScopeCommand::Info { scope } => cmd_scope_info(&store, &pass_src, ui, &scope),
            ScopeCommand::Export(args) => cmd_export(&store, &pass_src, ui, args),
            ScopeCommand::Passwd { scope } => cmd_scope_passwd(&store, &pass_src, ui, &scope),
            ScopeCommand::Delete { scope, yes } => {
                cmd_scope_delete(&store, &pass_src, ui, &scope, yes)
            }
        },
        Command::New(args) => cmd_new(&store, &pass_src, ui, args),
        Command::List(args) => cmd_list(&store, &pass_src, ui, args),
        Command::Inspect(args) => cmd_inspect(&store, &pass_src, ui, args),
        Command::Revoke(args) => cmd_revoke(&store, &pass_src, ui, args),
        Command::Export(args) => cmd_export(&store, &pass_src, ui, args),
        Command::Verify(args) => cmd_verify(&store, &pass_src, ui, args),
    }
}

fn cmd_scope_init(
    store: &VaultStore,
    pass_src: &PassphraseSource,
    ui: &Ui,
    scope: &str,
    ca_days: u32,
    default_ttl: u32,
    crl_days: u32,
) -> Result<()> {
    validate_scope(scope)?;
    validate_days("--ca-days", ca_days)?;
    validate_days("--default-ttl", default_ttl)?;
    validate_days("--crl-days", crl_days)?;
    if default_ttl > ca_days {
        return Err(AegisError::validation(format!(
            "--default-ttl ({default_ttl} days) cannot exceed --ca-days ({ca_days} days)"
        )));
    }

    if store.scope_path(scope).exists() {
        return Err(
            AegisError::already_exists(format!("scope \"{scope}\" already exists"))
                .with_hint(format!("Inspect it with `aegis scope info --scope {scope}`.")),
        );
    }

    let passphrase = pass_src.read_new_confirmed(
        &format!("Passphrase for new scope \"{scope}\": "),
        "Confirm passphrase: ",
    )?;

    let vault = store.init_scope(scope, &passphrase, ca_days, default_ttl, crl_days)?;
    let vault_path = store.scope_path(scope);

    if ui.json {
        ui.print_json(&serde_json::json!({
            "scope": vault.scope,
            "vault_path": vault_path,
            "ca_subject": vault.ca.subject_cn,
            "ca_algorithm": vault.ca.algorithm,
            "ca_serial": vault.ca.serial_hex,
            "ca_fingerprint_sha256": vault.ca.fingerprint_sha256,
            "ca_not_after": vault.ca.not_after,
            "default_cert_ttl_days": vault.defaults.cert_ttl_days,
            "default_crl_ttl_days": vault.defaults.crl_ttl_days,
        }));
        return Ok(());
    }

    if ui.quiet {
        println!("{}", vault_path.display());
        return Ok(());
    }

    ui.ok_header(&format!("Initialized scope \"{scope}\""));
    ui.kv_accent("Scope", &vault.scope);
    ui.kv("Root CA", &vault.ca.subject_cn);
    ui.kv("Algorithm", "ECDSA P-256 (SHA-256)");
    ui.kv("CA Serial", &vault.ca.serial_hex);
    ui.kv("Fingerprint", &vault.ca.fingerprint_sha256);
    ui.kv(
        "CA Expires",
        &format!(
            "{} ({ca_days} days)",
            vault.ca.not_after.format("%Y-%m-%d %H:%M UTC")
        ),
    );
    ui.kv("Default TTL", &format!("{default_ttl} days"));
    ui.kv("Vault", &vault_path.display().to_string());
    ui.hint(&format!(
        "Export Caddy trust bundle: aegis export --scope {scope} -o ./{scope}-bundle --caddy-snippet"
    ));
    Ok(())
}

fn cmd_scope_list(store: &VaultStore, ui: &Ui) -> Result<()> {
    let scopes = store.list_scopes()?;

    if ui.json {
        ui.print_json(&serde_json::json!({
            "scopes": scopes,
        }));
        return Ok(());
    }

    if ui.quiet {
        for s in &scopes {
            println!("{s}");
        }
        return Ok(());
    }

    ui.section_header("SCOPES", Some(&format!("({})", scopes.len())));
    if scopes.is_empty() {
        println!("  (no scopes yet)");
        ui.hint("Create your first scope: aegis scope init prod");
        return Ok(());
    }

    for s in &scopes {
        if ui.color {
            println!("  {} {}", "◆".cyan(), s.bold());
        } else {
            println!("  * {s}");
        }
    }
    ui.hint("Inspect certs in a scope: aegis list --scope <name>");
    Ok(())
}

fn cmd_scope_info(
    store: &VaultStore,
    pass_src: &PassphraseSource,
    ui: &Ui,
    scope: &str,
) -> Result<()> {
    validate_scope(scope)?;
    let passphrase =
        pass_src.read_existing(&format!("Passphrase for scope \"{scope}\": "))?;
    let vault = store.load_scope(scope, &passphrase)?;

    let now = Utc::now();
    let total = vault.certs.len();
    let active = vault.certs.iter().filter(|c| c.status(now) == "active").count();
    let revoked = vault.certs.iter().filter(|c| c.status(now) == "revoked").count();
    let expired = vault.certs.iter().filter(|c| c.status(now) == "expired").count();

    if ui.json {
        ui.print_json(&serde_json::json!({
            "scope": vault.scope,
            "created_at": vault.created_at,
            "ca": {
                "subject": vault.ca.subject_cn,
                "algorithm": vault.ca.algorithm,
                "serial": vault.ca.serial_hex,
                "fingerprint_sha256": vault.ca.fingerprint_sha256,
                "not_before": vault.ca.not_before,
                "not_after": vault.ca.not_after,
            },
            "crl_number": vault.crl_number,
            "counts": {
                "total": total,
                "active": active,
                "revoked": revoked,
                "expired": expired,
            },
            "defaults": vault.defaults,
        }));
        return Ok(());
    }

    ui.section_header(&format!("SCOPE: {}", vault.scope), None);
    ui.kv("Root CA", &vault.ca.subject_cn);
    ui.kv("Algorithm", "ECDSA P-256 (SHA-256)");
    ui.kv("CA Serial", &vault.ca.serial_hex);
    ui.kv("Fingerprint", &vault.ca.fingerprint_sha256);
    ui.kv(
        "CA Validity",
        &format!(
            "{} -> {}",
            vault.ca.not_before.format("%Y-%m-%d"),
            vault.ca.not_after.format("%Y-%m-%d")
        ),
    );
    ui.kv("CRL Number", &format!("#{}", vault.crl_number));
    ui.kv(
        "Certificates",
        &format!("{total} total ({active} active, {revoked} revoked, {expired} expired)"),
    );
    ui.kv(
        "Defaults",
        &format!(
            "cert TTL {}d, CRL window {}d",
            vault.defaults.cert_ttl_days, vault.defaults.crl_ttl_days
        ),
    );
    ui.kv("Vault", &store.scope_path(scope).display().to_string());
    println!();
    Ok(())
}

fn cmd_scope_passwd(
    store: &VaultStore,
    pass_src: &PassphraseSource,
    ui: &Ui,
    scope: &str,
) -> Result<()> {
    validate_scope(scope)?;
    let current =
        pass_src.read_existing(&format!("Current passphrase for scope \"{scope}\": "))?;

    let _lock = store.acquire_lock_existing(scope)?;
    let vault = store.load_scope(scope, &current)?;

    let new_pass = PassphraseSource::Interactive.read_new_confirmed(
        &format!("New passphrase for scope \"{scope}\": "),
        "Confirm new passphrase: ",
    )?;

    store.save_scope_unlocked(scope, &new_pass, &vault)?;

    if ui.json {
        ui.print_json(&serde_json::json!({
            "scope": scope,
            "passphrase_updated": true,
        }));
        return Ok(());
    }

    ui.ok_header(&format!("Updated passphrase for scope \"{scope}\""));
    ui.kv("Vault", &store.scope_path(scope).display().to_string());
    println!();
    Ok(())
}

fn cmd_scope_delete(
    store: &VaultStore,
    pass_src: &PassphraseSource,
    ui: &Ui,
    scope: &str,
    yes: bool,
) -> Result<()> {
    validate_scope(scope)?;
    let passphrase =
        pass_src.read_existing(&format!("Passphrase for scope \"{scope}\": "))?;

    let _lock = store.acquire_lock_existing(scope)?;
    let _vault = store.load_scope(scope, &passphrase)?;

    if !yes {
        let typed = prompt_line(&format!(
            "Type scope name \"{scope}\" to permanently delete it: "
        ))?;
        if typed != scope {
            return Err(AegisError::general(
                "confirmation did not match; scope was not deleted",
            ));
        }
    }

    store.delete_scope_unlocked(scope)?;

    if ui.json {
        ui.print_json(&serde_json::json!({
            "scope": scope,
            "deleted": true,
        }));
        return Ok(());
    }

    ui.ok_header(&format!("Deleted scope \"{scope}\""));
    Ok(())
}

fn cmd_export(
    store: &VaultStore,
    pass_src: &PassphraseSource,
    ui: &Ui,
    args: ExportArgs,
) -> Result<()> {
    validate_scope(&args.scope)?;
    let caddy_dir = normalize_caddy_dir(&args.caddy_dir)?;

    let passphrase =
        pass_src.read_existing(&format!("Passphrase for scope \"{}\": ", args.scope))?;
    let _lock = store.acquire_lock_existing(&args.scope)?;
    let mut vault = store.load_scope(&args.scope, &passphrase)?;

    let ca_path = args.output.join("ca.pem");
    let crl_path = args.output.join("crl.pem");
    let snippet_path = args.output.join("aegis.caddy");

    let mut targets = vec![ca_path.clone(), crl_path.clone()];
    if args.caddy_snippet {
        targets.push(snippet_path.clone());
    }
    check_output_conflicts(&targets, args.force)?;

    // RFC 5280 §5.2.3: every newly signed CRL MUST carry a strictly greater cRLNumber.
    vault.crl_number += 1;
    let crl_pem = VaultStore::generate_crl_pem(&vault)?;
    store.save_scope_unlocked(&args.scope, &passphrase, &vault)?;
    fs::create_dir_all(&args.output)?;

    write_file_mode(&ca_path, vault.ca.cert_pem.as_bytes(), 0o644)?;
    write_file_mode(&crl_path, crl_pem.as_bytes(), 0o644)?;

    let mut written_json = vec![ca_path.clone(), crl_path.clone()];
    if args.caddy_snippet {
        let snippet = VaultStore::render_caddy_snippet(&vault.scope, &caddy_dir);
        write_file_mode(&snippet_path, snippet.as_bytes(), 0o644)?;
        written_json.push(snippet_path.clone());
    }

    let revoked_count = vault.certs.iter().filter(|c| c.revoked.is_some()).count();

    if ui.json {
        ui.print_json(&serde_json::json!({
            "scope": vault.scope,
            "crl_number": vault.crl_number,
            "revoked_count": revoked_count,
            "files": written_json,
        }));
        return Ok(());
    }

    if ui.quiet {
        println!("{}", args.output.display());
        return Ok(());
    }

    ui.ok_header(&format!(
        "Exported Caddy verification bundle for scope \"{}\"",
        vault.scope
    ));
    ui.kv_accent("Scope", &vault.scope);
    ui.kv("CA Fingerprint", &vault.ca.fingerprint_sha256);
    ui.kv(
        "CRL",
        &format!("#{} ({revoked_count} revoked)", vault.crl_number),
    );
    ui.kv("Private Key", "NOT exported (owned by aegis only)");

    let mut file_rows = vec![
        ("ca.pem", "Scope Root CA public certificate (install 0640 root:caddy)"),
        ("crl.pem", "Signed X.509 v2 CRL (install 0640 root:caddy)"),
    ];
    if args.caddy_snippet {
        file_rows.push(("aegis.caddy", "Ready-to-import Caddyfile snippet (0644)"));
    }
    ui.files_block(&format!("{}/", args.output.display()), &file_rows);
    ui.hint(&format!(
        "Copy ca.pem & crl.pem to {caddy_dir}/ on your Caddy host (chown root:caddy, chmod 0640)."
    ));
    Ok(())
}

fn cmd_new(
    store: &VaultStore,
    pass_src: &PassphraseSource,
    ui: &Ui,
    args: NewArgs,
) -> Result<()> {
    validate_scope(&args.scope)?;
    validate_username(&args.username)?;
    let groups = normalize_groups(&args.groups)?;
    if let Some(d) = args.days {
        validate_days("--days", d)?;
    }

    let passphrase =
        pass_src.read_existing(&format!("Passphrase for scope \"{}\": ", args.scope))?;

    let out_dir = args
        .output
        .unwrap_or_else(|| PathBuf::from(format!("./{}-{}", args.scope, args.username)));

    let p12_path = out_dir.join(format!("{}.p12", args.username));
    let crt_path = out_dir.join(format!("{}.crt", args.username));
    let key_path = out_dir.join(format!("{}.key", args.username));
    let ca_path = out_dir.join("ca.pem");

    let mut target_paths = Vec::new();
    let write_p12 = matches!(args.format, BundleFormat::All | BundleFormat::P12);
    let write_pem = matches!(args.format, BundleFormat::All | BundleFormat::Pem);
    if write_p12 {
        target_paths.push(p12_path.clone());
    }
    if write_pem {
        target_paths.push(crt_path.clone());
        target_paths.push(key_path.clone());
        target_paths.push(ca_path.clone());
    }
    check_output_conflicts(&target_paths, args.force)?;

    let p12_pass: Option<Zeroizing<String>> = if !write_p12 {
        None
    } else if args.no_p12_passphrase {
        ui.warn("Creating PKCS#12 bundle with an empty passphrase (--no-p12-passphrase).");
        Some(Zeroizing::new(String::new()))
    } else if args.p12_prompt {
        let first = prompt_hidden("PKCS#12 import passphrase: ")?;
        if first.is_empty() {
            return Err(AegisError::validation(
                "PKCS#12 passphrase cannot be empty",
            )
            .with_hint("Pass --no-p12-passphrase if you intentionally want an unprotected bundle."));
        }
        let second = prompt_hidden("Confirm PKCS#12 passphrase: ")?;
        if *first != *second {
            return Err(AegisError::validation("PKCS#12 passphrases do not match"));
        }
        Some(first)
    } else {
        Some(generate_p12_passphrase())
    };

    let _lock = store.acquire_lock_existing(&args.scope)?;
    let mut vault = store.load_scope(&args.scope, &passphrase)?;

    let (cert, generated, ttl_days) =
        store.issue_cert(&mut vault, &args.username, groups, args.days, args.note)?;

    // Build PKCS#12 and ensure output directory exists before persisting the vault mutation.
    let p12_bytes = if let Some(pass) = &p12_pass {
        let friendly_name = format!("{} (aegis:{})", cert.username, vault.scope);
        Some(pki::build_pkcs12(
            &friendly_name,
            &generated.cert_der,
            &generated.key_der,
            &vault.ca.cert_pem,
            pass,
        )?)
    } else {
        None
    };

    if !out_dir.exists() {
        ensure_dir_0700(&out_dir)?;
    }
    store.save_scope_unlocked(&args.scope, &passphrase, &vault)?;

    let mut file_rows: Vec<(String, &'static str)> = Vec::new();
    if let Some(bytes) = &p12_bytes {
        write_file_mode(&p12_path, bytes, 0o600)?;
        file_rows.push((
            format!("{}.p12", cert.username),
            "PKCS#12 bundle (browser / OS keychain, mode 0600)",
        ));
    }
    if write_pem {
        write_file_mode(&crt_path, generated.cert_pem.as_bytes(), 0o600)?;
        write_file_mode(&key_path, generated.key_pem.as_bytes(), 0o600)?;
        write_file_mode(&ca_path, vault.ca.cert_pem.as_bytes(), 0o644)?;
        file_rows.push((
            format!("{}.crt", cert.username),
            "Client certificate (PEM, mode 0600)",
        ));
        file_rows.push((
            format!("{}.key", cert.username),
            "Client private key (PEM, mode 0600)",
        ));
        file_rows.push(("ca.pem".to_string(), "Scope Root CA public certificate (PEM)"));
    }

    if ui.json {
        // Only emit auto-generated PKCS#12 passphrases in JSON; never echo back a
        // passphrase the operator entered interactively via --p12-prompt.
        let json_p12_pass = if args.p12_prompt {
            None
        } else {
            p12_pass.as_deref().map(|s| s.as_str())
        };
        ui.print_json(&serde_json::json!({
            "scope": vault.scope,
            "username": cert.username,
            "groups": cert.groups,
            "serial": cert.serial_hex,
            "fingerprint_sha256": cert.fingerprint_sha256,
            "issued_at": cert.issued_at,
            "not_after": cert.not_after,
            "note": cert.note,
            "output_dir": out_dir,
            "files": target_paths,
            "p12_passphrase": json_p12_pass,
        }));
        return Ok(());
    }

    if ui.quiet {
        if let Some(pass) = &p12_pass {
            if !pass.is_empty() && !args.p12_prompt {
                // Never discard an auto-generated PKCS#12 passphrase silently.
                println!("{}\t{}", cert.serial_hex, pass.as_str());
                return Ok(());
            }
        }
        println!("{}", cert.serial_hex);
        return Ok(());
    }

    ui.ok_header("Issued client certificate");
    ui.kv_accent("Scope", &vault.scope);
    ui.kv("Username", &cert.username);
    ui.kv("Groups", &ui.format_groups(&cert.groups));
    ui.kv("Serial", &cert.serial_hex);
    ui.kv(
        "Expires",
        &format!(
            "{} ({ttl_days} days)",
            cert.not_after.format("%Y-%m-%d %H:%M UTC")
        ),
    );
    if let Some(note) = &cert.note {
        ui.kv("Note", note);
    }

    let borrowed: Vec<(&str, &str)> = file_rows.iter().map(|(a, b)| (a.as_str(), *b)).collect();
    ui.files_block(&format!("{}/", out_dir.display()), &borrowed);

    if let Some(pass) = &p12_pass {
        if !pass.is_empty() && !args.p12_prompt {
            ui.secret_box("PKCS#12 import passphrase (shown once)", pass);
        }
    }
    println!();
    Ok(())
}

fn cmd_list(
    store: &VaultStore,
    pass_src: &PassphraseSource,
    ui: &Ui,
    args: ListArgs,
) -> Result<()> {
    let Some(scope) = args.scope else {
        return cmd_scope_list(store, ui);
    };

    validate_scope(&scope)?;
    if let Some(g) = &args.group {
        validate_group(g)?;
    }

    let passphrase =
        pass_src.read_existing(&format!("Passphrase for scope \"{scope}\": "))?;
    let vault = store.load_scope(&scope, &passphrase)?;
    let now = Utc::now();

    let filtered: Vec<_> = vault
        .certs
        .iter()
        .filter(|c| {
            let st = c.status(now);
            let status_ok = match args.status {
                StatusFilter::All => true,
                StatusFilter::Active => st == "active",
                StatusFilter::Revoked => st == "revoked",
                StatusFilter::Expired => st == "expired",
            };
            let user_ok = args
                .user
                .as_ref()
                .map(|u| c.username == *u)
                .unwrap_or(true);
            let group_ok = args
                .group
                .as_ref()
                .map(|g| c.groups.iter().any(|cg| cg == g))
                .unwrap_or(true);
            status_ok && user_ok && group_ok
        })
        .collect();

    if ui.json {
        let items: Vec<_> = filtered
            .iter()
            .map(|c| {
                serde_json::json!({
                    "serial": c.serial_hex,
                    "username": c.username,
                    "groups": c.groups,
                    "status": c.status(now),
                    "issued_at": c.issued_at,
                    "not_after": c.not_after,
                    "note": c.note,
                    "revoked": c.revoked,
                })
            })
            .collect();
        ui.print_json(&serde_json::json!({
            "scope": vault.scope,
            "certificates": items,
        }));
        return Ok(());
    }

    if ui.quiet {
        for c in &filtered {
            println!("{}", c.serial_hex);
        }
        return Ok(());
    }

    let active = filtered.iter().filter(|c| c.status(now) == "active").count();
    let revoked = filtered.iter().filter(|c| c.status(now) == "revoked").count();
    let expired = filtered.iter().filter(|c| c.status(now) == "expired").count();

    ui.section_header(
        &format!("SCOPE: {}", vault.scope),
        Some(&format!(
            "({} shown: {active} active, {revoked} revoked, {expired} expired)",
            filtered.len()
        )),
    );

    if filtered.is_empty() {
        println!("  (no matching certificates)");
        ui.hint(&format!(
            "Issue a certificate: aegis new --scope {scope} --username alice --groups admin"
        ));
        return Ok(());
    }

    let rows: Vec<Vec<(String, usize)>> = filtered
        .iter()
        .map(|c| {
            let short = c.short_serial();
            let serial_cell = if ui.color {
                (format!("{}", short.cyan()), short.len())
            } else {
                (short.to_string(), short.len())
            };

            let user_cell = if ui.color {
                (format!("{}", c.username.bold()), c.username.len())
            } else {
                (c.username.clone(), c.username.len())
            };

            let groups_plain = if c.groups.is_empty() {
                "(none)".to_string()
            } else {
                c.groups.join(", ")
            };
            let groups_cell = (ui.format_groups(&c.groups), groups_plain.len());

            let st = c.status(now);
            let status_vis_len = st.len() + 2;
            let status_cell = (ui.status_badge(st), status_vis_len);

            let issued = c.issued_at.format("%Y-%m-%d").to_string();
            let expires = c.not_after.format("%Y-%m-%d").to_string();
            let note_raw = c.note.as_deref().unwrap_or("—");
            let note_cell = if ui.color {
                (format!("{}", note_raw.dimmed()), note_raw.chars().count())
            } else {
                (note_raw.to_string(), note_raw.chars().count())
            };

            vec![
                serial_cell,
                user_cell,
                groups_cell,
                status_cell,
                (issued.clone(), issued.len()),
                (expires.clone(), expires.len()),
                note_cell,
            ]
        })
        .collect();

    ui.print_table(
        &["SERIAL", "USER", "GROUPS", "STATUS", "ISSUED", "EXPIRES", "NOTE"],
        &rows,
    );
    println!();
    Ok(())
}

fn cmd_inspect(
    store: &VaultStore,
    pass_src: &PassphraseSource,
    ui: &Ui,
    args: InspectArgs,
) -> Result<()> {
    // If `--scope` is explicitly provided, always inspect by serial in that scope's vault.
    if let Some(scope) = args.scope {
        validate_scope(&scope)?;
        let serial_prefix = validate_serial_query(&args.target)?;
        let passphrase =
            pass_src.read_existing(&format!("Passphrase for scope \"{scope}\": "))?;
        let vault = store.load_scope(&scope, &passphrase)?;
        let cert = resolve_serial(&vault, &serial_prefix)?;
        let now = Utc::now();
        let status = cert.status(now);

        if ui.json {
            ui.print_json(&serde_json::json!({
                "source": "vault",
                "scope": vault.scope,
                "status": status,
                "certificate": cert,
            }));
            return Ok(());
        }

        ui.section_header(&format!("CERTIFICATE {}", cert.short_serial()), None);
        ui.kv_accent("Scope", &vault.scope);
        ui.kv("Status", &ui.status_badge(status));
        ui.kv("Username", &cert.username);
        ui.kv("Groups", &ui.format_groups(&cert.groups));
        ui.kv("Serial", &cert.serial_hex);
        ui.kv("Fingerprint", &cert.fingerprint_sha256);
        ui.kv(
            "Issued",
            &cert.issued_at.format("%Y-%m-%d %H:%M UTC").to_string(),
        );
        ui.kv(
            "Expires",
            &cert.not_after.format("%Y-%m-%d %H:%M UTC").to_string(),
        );
        if let Some(note) = &cert.note {
            ui.kv("Note", note);
        }
        if let Some(rev) = &cert.revoked {
            ui.kv(
                "Revoked At",
                &rev.revoked_at.format("%Y-%m-%d %H:%M UTC").to_string(),
            );
            ui.kv("Reason", &rev.reason);
        }
        println!();
        return Ok(());
    }

    let as_path = Path::new(&args.target);
    if !as_path.exists() || !as_path.is_file() {
        return Err(AegisError::validation(format!(
            "\"{}\" is not an existing file; pass --scope <name> to inspect by serial",
            args.target
        )));
    }

    let pem = read_file_to_string_limited(as_path, MAX_INPUT_FILE_BYTES).map_err(|e| {
        AegisError::not_found(format!(
            "failed to read certificate file {}: {e}",
            as_path.display()
        ))
    })?;
    let parsed = pki::parse_cert_pem(&pem)?;
    let groups_vec = parsed.groups.clone().unwrap_or_default();

    if ui.json {
        ui.print_json(&serde_json::json!({
            "source": "file",
            "path": as_path,
            "subject_cn": parsed.subject_cn,
            "subject_o": parsed.subject_o,
            "scope": parsed.scope,
            "groups": parsed.groups,
            "serial": parsed.serial_hex,
            "not_before": parsed.not_before,
            "not_after": parsed.not_after,
            "fingerprint_sha256": parsed.fingerprint_sha256,
            "is_ca": parsed.is_ca,
            "digital_signature_ku": parsed.has_digital_signature_ku,
            "client_auth_eku": parsed.has_client_auth_eku,
            "unknown_critical_extensions": parsed.unknown_critical_extensions,
            "oids": {
                "aegisScope": OID_AEGIS_SCOPE_STR,
                "aegisGroups": OID_AEGIS_GROUPS_STR,
            }
        }));
        return Ok(());
    }

    ui.section_header("CERTIFICATE (offline file)", None);
    ui.kv("File", &as_path.display().to_string());
    if let Some(scope) = &parsed.scope {
        ui.kv_accent("Scope", scope);
    } else {
        ui.kv("Scope", "(not an Aegis client cert)");
    }
    ui.kv(
        "Subject CN",
        parsed.subject_cn.as_deref().unwrap_or("(none)"),
    );
    if let Some(org) = &parsed.subject_o {
        ui.kv("Subject O", org);
    }
    if parsed.groups.is_some() {
        ui.kv("Groups", &ui.format_groups(&groups_vec));
    }
    ui.kv("Serial", &parsed.serial_hex);
    ui.kv("Fingerprint", &parsed.fingerprint_sha256);
    ui.kv("Is CA", if parsed.is_ca { "yes" } else { "no" });
    ui.kv(
        "Valid From",
        &parsed.not_before.format("%Y-%m-%d %H:%M UTC").to_string(),
    );
    ui.kv(
        "Valid Until",
        &parsed.not_after.format("%Y-%m-%d %H:%M UTC").to_string(),
    );
    ui.kv(
        "OIDs",
        &format!("scope={OID_AEGIS_SCOPE_STR}, groups={OID_AEGIS_GROUPS_STR}"),
    );
    println!();
    Ok(())
}

fn cmd_revoke(
    store: &VaultStore,
    pass_src: &PassphraseSource,
    ui: &Ui,
    args: RevokeArgs,
) -> Result<()> {
    validate_scope(&args.scope)?;
    let passphrase =
        pass_src.read_existing(&format!("Passphrase for scope \"{}\": ", args.scope))?;

    let _lock = store.acquire_lock_existing(&args.scope)?;
    let mut vault = store.load_scope(&args.scope, &passphrase)?;
    let now = Utc::now();

    let target_serials: Vec<String> = if let Some(serial_arg) = &args.serial {
        let prefix = validate_serial_query(serial_arg)?;
        let cert = resolve_serial(&vault, &prefix)?;
        if cert.revoked.is_some() {
            return Err(AegisError::general(format!(
                "certificate {} is already revoked",
                cert.short_serial()
            )));
        }
        vec![cert.serial_hex.clone()]
    } else if let Some(username) = &args.username {
        validate_username(username)?;
        let serials: Vec<String> = vault
            .certs
            .iter()
            .filter(|c| c.username == *username && c.status(now) == "active")
            .map(|c| c.serial_hex.clone())
            .collect();
        if serials.is_empty() {
            return Err(AegisError::not_found(format!(
                "no active certificates found for user \"{username}\" in scope \"{}\"",
                args.scope
            )));
        }
        if !args.yes {
            let reply = prompt_line(&format!(
                "Revoke {} active certificate(s) for \"{username}\" in scope \"{}\"? [y/N]: ",
                serials.len(),
                args.scope
            ))?;
            if !matches!(reply.to_ascii_lowercase().as_str(), "y" | "yes") {
                return Err(AegisError::general("revocation cancelled"));
            }
        }
        serials
    } else {
        return Err(AegisError::validation(
            "specify either a certificate <serial> or --username <user>",
        ));
    };

    let reason = args.reason.as_str().to_string();
    for c in &mut vault.certs {
        if target_serials.contains(&c.serial_hex) {
            c.revoked = Some(RevocationRecord {
                revoked_at: now,
                reason: reason.clone(),
            });
        }
    }
    vault.crl_number += 1;

    // Generate CRL before saving if -o was requested, so any CA-expiry error aborts cleanly.
    let rendered_crl = if args.output.is_some() {
        Some(VaultStore::generate_crl_pem(&vault)?)
    } else {
        None
    };

    store.save_scope_unlocked(&args.scope, &passphrase, &vault)?;

    let mut crl_written: Option<PathBuf> = None;
    if let (Some(out_dir), Some(crl_pem)) = (&args.output, rendered_crl) {
        fs::create_dir_all(out_dir)?;
        let crl_path = out_dir.join("crl.pem");
        write_file_mode(&crl_path, crl_pem.as_bytes(), 0o644)?;
        crl_written = Some(crl_path);
    }

    if ui.json {
        ui.print_json(&serde_json::json!({
            "scope": vault.scope,
            "revoked_serials": target_serials,
            "reason": reason,
            "crl_number": vault.crl_number,
            "crl_path": crl_written,
        }));
        return Ok(());
    }

    ui.ok_header(&format!(
        "Revoked {} certificate(s) in scope \"{}\"",
        target_serials.len(),
        vault.scope
    ));
    for s in &target_serials {
        ui.kv("Serial", s);
    }
    ui.kv("Reason", &reason);
    ui.kv("CRL Number", &format!("#{}", vault.crl_number));

    if let Some(path) = crl_written {
        ui.files_block(
            &format!("{}/", path.parent().unwrap_or(Path::new(".")).display()),
            &[("crl.pem", "Updated signed X.509 v2 CRL")],
        );
        ui.hint(
            "Atomically copy crl.pem to /etc/aegis/crl.pem on your Caddy host (0640 root:caddy).",
        );
    } else {
        ui.hint(&format!(
            "Export updated CRL for Caddy: aegis export --scope {} -o ./bundle --force",
            vault.scope
        ));
    }
    Ok(())
}

fn cmd_verify(
    store: &VaultStore,
    pass_src: &PassphraseSource,
    ui: &Ui,
    args: VerifyArgs,
) -> Result<()> {
    validate_scope(&args.scope)?;
    let required_groups = normalize_groups(&args.require_groups)?;
    let pem = read_file_to_string_limited(&args.cert, MAX_INPUT_FILE_BYTES).map_err(|e| {
        AegisError::not_found(format!(
            "failed to read certificate file {}: {e}",
            args.cert.display()
        ))
    })?;
    let parsed = pki::parse_cert_pem(&pem)?;

    let passphrase =
        pass_src.read_existing(&format!("Passphrase for scope \"{}\": ", args.scope))?;
    let vault = store.load_scope(&args.scope, &passphrase)?;
    let now = Utc::now();

    let mut failures: Vec<String> = Vec::new();
    if now < vault.ca.not_before || now > vault.ca.not_after {
        failures.push(format!(
            "CA_EXPIRED: scope Root CA is outside its validity window ({} -> {})",
            vault.ca.not_before.format("%Y-%m-%d"),
            vault.ca.not_after.format("%Y-%m-%d")
        ));
    }
    if !pki::verify_cert_signature(&parsed.raw_cert, &vault.ca.cert_pem)? {
        failures.push(
            "INVALID_SIGNATURE: certificate was not signed by this scope's Root CA with ECDSA-SHA256"
                .into(),
        );
    }
    if parsed.is_ca {
        failures.push("INVALID_CERT: CA certificate cannot be used as a client certificate".into());
    }
    if !parsed.has_digital_signature_ku {
        failures.push("INVALID_KEY_USAGE: missing digitalSignature key usage".into());
    }
    if !parsed.has_client_auth_eku {
        failures.push("INVALID_EKU: missing id-kp-clientAuth extended key usage".into());
    }
    if !parsed.unknown_critical_extensions.is_empty() {
        failures.push(format!(
            "UNSUPPORTED_CRITICAL_EXT: unrecognized critical X.509 extension(s): {}",
            parsed.unknown_critical_extensions.join(", ")
        ));
    }
    match parsed.subject_cn.as_deref() {
        Some(cn) => {
            if let Err(err) = validate_username(cn) {
                failures.push(format!("INVALID_CN: {err}"));
            }
        }
        None => failures.push("MISSING_CN: certificate lacks a Subject CommonName".into()),
    }
    match &parsed.scope {
        Some(s) if s == &vault.scope => {}
        Some(other) => failures.push(format!(
            "WRONG_SCOPE: certificate scope is \"{other}\" (expected \"{}\")",
            vault.scope
        )),
        None => failures.push("MISSING_SCOPE: certificate lacks aegisScope extension".into()),
    }
    match &parsed.groups {
        None => failures.push("MISSING_GROUPS: certificate lacks aegisGroups extension".into()),
        Some(gs) => {
            let mut seen = std::collections::HashSet::with_capacity(gs.len());
            for g in gs {
                if let Err(err) = validate_group(g) {
                    failures.push(format!("INVALID_GROUP: {err}"));
                } else if !seen.insert(g.as_str()) {
                    failures.push(format!("DUPLICATE_GROUP: duplicate group claim \"{g}\""));
                }
            }
        }
    }
    if now < parsed.not_before || now > parsed.not_after {
        failures.push("EXPIRED: certificate is outside its validity window".into());
    }
    if let Some(rec) = vault
        .certs
        .iter()
        .find(|c| c.serial_hex == parsed.serial_hex)
    {
        if let Some(rev) = &rec.revoked {
            failures.push(format!(
                "REVOKED: revoked at {} (reason: {})",
                rev.revoked_at.format("%Y-%m-%d %H:%M UTC"),
                rev.reason
            ));
        }
    }
    let cert_groups = parsed.groups.clone().unwrap_or_default();
    if !required_groups.is_empty() {
        let has_match = required_groups
            .iter()
            .any(|rg| cert_groups.iter().any(|g| g == rg));
        if !has_match {
            failures.push(format!(
                "UNAUTHORIZED: requires one of [{}], certificate has [{}]",
                required_groups.join(", "),
                cert_groups.join(", ")
            ));
        }
    }

    let valid = failures.is_empty();
    let username = parsed.subject_cn.as_deref().unwrap_or("(unknown)");

    if ui.json {
        ui.print_json(&serde_json::json!({
            "valid": valid,
            "scope": vault.scope,
            "username": username,
            "groups": cert_groups,
            "serial": parsed.serial_hex,
            "failures": failures,
        }));
        if !valid {
            // Return silently so `vault` and `passphrase` drop and zeroize cleanly before exit.
            return Err(AegisError::silent(ExitCode::General));
        }
        return Ok(());
    }

    if valid {
        ui.ok_header("Certificate is VALID");
        ui.kv_accent("Scope", &vault.scope);
        ui.kv("Username", username);
        ui.kv("Groups", &ui.format_groups(&cert_groups));
        ui.kv("Serial", &parsed.serial_hex);
        println!();
        Ok(())
    } else {
        Err(AegisError::general(format!(
            "certificate verification failed:\n    - {}",
            failures.join("\n    - ")
        )))
    }
}
