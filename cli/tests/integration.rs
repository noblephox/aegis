use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Output};

use serde_json::Value;
use tempfile::TempDir;

fn aegis_bin() -> PathBuf {
    PathBuf::from(env!("CARGO_BIN_EXE_aegis"))
}

fn write_pass(dir: &Path, name: &str, pass: &str) -> PathBuf {
    let p = dir.join(name);
    fs::write(&p, format!("{pass}\n")).unwrap();
    p
}

fn run_aegis(home: &Path, pass_file: Option<&Path>, args: &[&str]) -> Output {
    let mut cmd = Command::new(aegis_bin());
    cmd.arg("--home").arg(home).arg("--no-color");
    if let Some(pf) = pass_file {
        cmd.arg("--passphrase-file").arg(pf);
    }
    cmd.args(args);
    cmd.output().expect("failed to execute aegis binary")
}

fn assert_ok(out: &Output) -> String {
    if !out.status.success() {
        panic!(
            "command failed (code {:?})\nstdout:\n{}\nstderr:\n{}",
            out.status.code(),
            String::from_utf8_lossy(&out.stdout),
            String::from_utf8_lossy(&out.stderr),
        );
    }
    String::from_utf8_lossy(&out.stdout).to_string()
}

#[test]
fn full_lifecycle_security_and_openssl_interop() {
    let tmp = TempDir::new().unwrap();
    let home = tmp.path().join("aegis-home");
    let pass_prod = write_pass(tmp.path(), "prod.pass", "correct-horse-battery-staple");
    let pass_other = write_pass(tmp.path(), "other.pass", "different-scope-passphrase");
    let pass_wrong = write_pass(tmp.path(), "wrong.pass", "totally-wrong");

    // 1. Initialize two independent scopes with different passphrases.
    let init_out = assert_ok(&run_aegis(
        &home,
        Some(&pass_prod),
        &["--json", "scope", "init", "prod"],
    ));
    let init_json: Value = serde_json::from_str(&init_out).unwrap();
    assert_eq!(init_json["scope"], "prod");

    assert_ok(&run_aegis(
        &home,
        Some(&pass_other),
        &["scope", "init", "staging"],
    ));

    // 2. Listing scopes works with NO passphrase.
    let list_scopes_out = assert_ok(&run_aegis(&home, None, &["--json", "list"]));
    let scopes_json: Value = serde_json::from_str(&list_scopes_out).unwrap();
    assert_eq!(scopes_json["scopes"], serde_json::json!(["prod", "staging"]));

    // 3. Export public Caddy bundle (ca.pem + crl.pem + aegis.caddy).
    let bundle_dir = tmp.path().join("caddy-bundle");
    assert_ok(&run_aegis(
        &home,
        Some(&pass_prod),
        &[
            "export",
            "--scope",
            "prod",
            "-o",
            bundle_dir.to_str().unwrap(),
            "--caddy-snippet",
        ],
    ));
    let ca_pem = fs::read_to_string(bundle_dir.join("ca.pem")).unwrap();
    let crl_pem = fs::read_to_string(bundle_dir.join("crl.pem")).unwrap();
    let snippet = fs::read_to_string(bundle_dir.join("aegis.caddy")).unwrap();
    assert!(ca_pem.contains("BEGIN CERTIFICATE"));
    assert!(!ca_pem.contains("PRIVATE KEY"));
    assert!(crl_pem.contains("BEGIN X509 CRL"));
    assert!(snippet.contains("scope prod"));
    assert!(snippet.contains("import aegis_tls"));
    // Snippet must NOT emit an active global `{ ... }` block that collides with Caddyfile.
    assert!(
        !snippet.lines().any(|l| l.trim() == "{"),
        "aegis.caddy should not contain an uncommented global options block"
    );

    // 4. Issue client cert with groups (alice) and without groups (guest).
    let alice_dir = tmp.path().join("alice");
    let alice_out = assert_ok(&run_aegis(
        &home,
        Some(&pass_prod),
        &[
            "--json",
            "new",
            "--scope",
            "prod",
            "--username",
            "alice",
            "--groups",
            "ops,admin,ops",
            "-o",
            alice_dir.to_str().unwrap(),
            "--note",
            "MacBook Pro",
        ],
    ));
    let alice_json: Value = serde_json::from_str(&alice_out).unwrap();
    let alice_serial = alice_json["serial"].as_str().unwrap().to_string();
    let alice_p12_pass = alice_json["p12_passphrase"].as_str().unwrap().to_string();
    assert_eq!(alice_json["groups"], serde_json::json!(["admin", "ops"]));
    assert!(!alice_p12_pass.is_empty());

    let guest_dir = tmp.path().join("guest");
    let guest_out = assert_ok(&run_aegis(
        &home,
        Some(&pass_prod),
        &[
            "--json",
            "new",
            "--scope",
            "prod",
            "--username",
            "guest",
            "-o",
            guest_dir.to_str().unwrap(),
        ],
    ));
    let guest_json: Value = serde_json::from_str(&guest_out).unwrap();
    assert_eq!(guest_json["groups"], serde_json::json!([]));

    // 5. Verify output conflict protection (exit 5 without --force).
    let conflict = run_aegis(
        &home,
        Some(&pass_prod),
        &[
            "new",
            "--scope",
            "prod",
            "--username",
            "alice",
            "-o",
            alice_dir.to_str().unwrap(),
        ],
    );
    assert_eq!(conflict.status.code(), Some(5));

    // 6. Verify encryption-at-rest & Unix file permissions!
    let vault_file = home.join("scopes/prod.aegis");
    let vault_raw = fs::read_to_string(&vault_file).unwrap();
    assert!(!vault_raw.contains("alice"), "username leaked in plaintext!");
    assert!(!vault_raw.contains("admin"), "group leaked in plaintext!");
    assert!(!vault_raw.contains("MacBook"), "note leaked in plaintext!");
    assert!(!vault_raw.contains("BEGIN CERTIFICATE"), "cert leaked!");
    assert!(!vault_raw.contains("BEGIN PRIVATE KEY"), "key leaked!");
    assert!(!vault_raw.contains(&alice_serial), "serial leaked!");

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(fs::metadata(&vault_file).unwrap().permissions().mode() & 0o777, 0o600);
        assert_eq!(
            fs::metadata(alice_dir.join("alice.key"))
                .unwrap()
                .permissions()
                .mode()
                & 0o777,
            0o600
        );
        assert_eq!(
            fs::metadata(alice_dir.join("alice.p12"))
                .unwrap()
                .permissions()
                .mode()
                & 0o777,
            0o600
        );
    }

    // 7. Wrong passphrase returns exit code 3.
    let bad_pass = run_aegis(&home, Some(&pass_wrong), &["list", "--scope", "prod"]);
    assert_eq!(bad_pass.status.code(), Some(3));

    // 8. Renaming prod.aegis -> fake.aegis MUST fail AAD verification (exit code 3).
    let renamed = home.join("scopes/fake.aegis");
    fs::copy(&vault_file, &renamed).unwrap();
    let aad_fail = run_aegis(&home, Some(&pass_prod), &["list", "--scope", "fake"]);
    assert_eq!(aad_fail.status.code(), Some(3));
    fs::remove_file(&renamed).unwrap();

    // 9. Offline file inspect needs NO passphrase and extracts real X.509 OIDs.
    let inspect_out = assert_ok(&run_aegis(
        &home,
        None,
        &["--json", "inspect", alice_dir.join("alice.crt").to_str().unwrap()],
    ));
    let inspect_json: Value = serde_json::from_str(&inspect_out).unwrap();
    assert_eq!(inspect_json["scope"], "prod");
    assert_eq!(inspect_json["subject_cn"], "alice");
    assert_eq!(inspect_json["groups"], serde_json::json!(["admin", "ops"]));
    assert_eq!(inspect_json["serial"], alice_serial);
    assert_eq!(inspect_json["is_ca"], false);
    assert_eq!(inspect_json["client_auth_eku"], true);

    // 10. Serial prefix lookup inside vault works.
    let prefix = &alice_serial[..8];
    let inspect_serial = assert_ok(&run_aegis(
        &home,
        Some(&pass_prod),
        &["--json", "inspect", prefix, "--scope", "prod"],
    ));
    let inspect_serial_json: Value = serde_json::from_str(&inspect_serial).unwrap();
    assert_eq!(inspect_serial_json["status"], "active");

    // 11. Local cryptographic verification:
    //     - valid with matching group
    //     - fails with missing group
    //     - fails against different scope (`staging`)
    assert_ok(&run_aegis(
        &home,
        Some(&pass_prod),
        &[
            "verify",
            "--scope",
            "prod",
            alice_dir.join("alice.crt").to_str().unwrap(),
            "--require-group",
            "ops",
        ],
    ));
    let missing_group = run_aegis(
        &home,
        Some(&pass_prod),
        &[
            "verify",
            "--scope",
            "prod",
            alice_dir.join("alice.crt").to_str().unwrap(),
            "--require-group",
            "billing",
        ],
    );
    assert_eq!(missing_group.status.code(), Some(1));

    let cross_scope = run_aegis(
        &home,
        Some(&pass_other),
        &[
            "verify",
            "--scope",
            "staging",
            alice_dir.join("alice.crt").to_str().unwrap(),
        ],
    );
    assert_eq!(cross_scope.status.code(), Some(1));

    // 12. OpenSSL interoperability check (if `openssl` is installed in PATH).
    if Command::new("openssl").arg("version").output().is_ok() {
        // Verify client cert chain against exported ca.pem (purpose sslclient).
        let ossl_verify = Command::new("openssl")
            .args([
                "verify",
                "-purpose",
                "sslclient",
                "-CAfile",
                bundle_dir.join("ca.pem").to_str().unwrap(),
                alice_dir.join("alice.crt").to_str().unwrap(),
            ])
            .output()
            .unwrap();
        assert!(
            ossl_verify.status.success(),
            "openssl verify failed: {}",
            String::from_utf8_lossy(&ossl_verify.stderr)
        );

        // Verify empty CRL signature against ca.pem.
        let ossl_crl = Command::new("openssl")
            .args([
                "crl",
                "-in",
                bundle_dir.join("crl.pem").to_str().unwrap(),
                "-CAfile",
                bundle_dir.join("ca.pem").to_str().unwrap(),
                "-noout",
            ])
            .output()
            .unwrap();
        assert!(
            ossl_crl.status.success(),
            "openssl crl verify failed: {}",
            String::from_utf8_lossy(&ossl_crl.stderr)
        );

        // Verify PKCS#12 archive decrypts & validates MAC under modern OpenSSL
        // and uses >= 150,000 PBKDF2 iterations.
        let ossl_p12 = Command::new("openssl")
            .args([
                "pkcs12",
                "-in",
                alice_dir.join("alice.p12").to_str().unwrap(),
                "-info",
                "-noout",
                "-passin",
                &format!("pass:{alice_p12_pass}"),
                "-passout",
                "pass:temp",
            ])
            .output()
            .unwrap();
        assert!(
            ossl_p12.status.success(),
            "openssl pkcs12 failed: {}",
            String::from_utf8_lossy(&ossl_p12.stderr)
        );
        let p12_info = String::from_utf8_lossy(&ossl_p12.stderr);
        assert!(
            p12_info.contains("150000"),
            "expected 150000 PBKDF2 iterations in pkcs12 info, got:\n{p12_info}"
        );

        // Verify RFC 5280 UTCTIME encoding on pre-2050 cert and CRL.
        let cert_asn1 = Command::new("openssl")
            .args([
                "asn1parse",
                "-in",
                alice_dir.join("alice.crt").to_str().unwrap(),
            ])
            .output()
            .unwrap();
        let cert_asn1_str = String::from_utf8_lossy(&cert_asn1.stdout);
        assert!(cert_asn1_str.contains("UTCTIME"), "expected UTCTIME in cert");
        assert!(
            !cert_asn1_str.contains("GENERALIZEDTIME"),
            "unexpected GENERALIZEDTIME in pre-2050 cert"
        );

        let crl_asn1 = Command::new("openssl")
            .args([
                "asn1parse",
                "-in",
                bundle_dir.join("crl.pem").to_str().unwrap(),
            ])
            .output()
            .unwrap();
        let crl_asn1_str = String::from_utf8_lossy(&crl_asn1.stdout);
        assert!(crl_asn1_str.contains("UTCTIME"), "expected UTCTIME in CRL");
        assert!(
            !crl_asn1_str.contains("GENERALIZEDTIME"),
            "unexpected GENERALIZEDTIME in pre-2050 CRL"
        );
    }

    // 12b. Regression tests from REVIEW.md:
    // - huge --days returns exit code 2 (no overflow panic)
    let huge_days = run_aegis(
        &home,
        Some(&pass_prod),
        &[
            "new",
            "--scope",
            "prod",
            "--username",
            "overflow",
            "--days",
            "100000000",
        ],
    );
    assert_eq!(huge_days.status.code(), Some(2));

    // - --quiet with auto-generated .p12 still outputs `<serial>\t<passphrase>`
    let quiet_dir = tmp.path().join("quiet-user");
    let quiet_out = assert_ok(&run_aegis(
        &home,
        Some(&pass_prod),
        &[
            "--quiet",
            "new",
            "--scope",
            "prod",
            "--username",
            "quietuser",
            "-o",
            quiet_dir.to_str().unwrap(),
        ],
    ));
    let parts: Vec<&str> = quiet_out.trim().split('\t').collect();
    assert_eq!(parts.len(), 2, "expected <serial>\\t<p12_pass>, got: {quiet_out}");
    assert_eq!(parts[0].len(), 32);
    assert_eq!(parts[1].len(), 24);

    // - nonexistent scope does not leave stray .lock files
    let missing_scope = run_aegis(
        &home,
        Some(&pass_prod),
        &["new", "--scope", "doesnotexist", "--username", "bob"],
    );
    assert_eq!(missing_scope.status.code(), Some(4));
    assert!(!home.join("scopes/.doesnotexist.lock").exists());

    // 13. Revoke alice by serial prefix, export updated CRL, verify OpenSSL rejects revoked cert!
    assert_ok(&run_aegis(
        &home,
        Some(&pass_prod),
        &[
            "revoke",
            "--scope",
            "prod",
            prefix,
            "--reason",
            "key-compromise",
            "-o",
            bundle_dir.to_str().unwrap(),
        ],
    ));

    // Aegis verify now rejects alice as revoked.
    let revoked_verify = run_aegis(
        &home,
        Some(&pass_prod),
        &[
            "verify",
            "--scope",
            "prod",
            alice_dir.join("alice.crt").to_str().unwrap(),
        ],
    );
    assert_eq!(revoked_verify.status.code(), Some(1));

    // OpenSSL verify WITH `-crl_check` now rejects alice and still accepts guest!
    if Command::new("openssl").arg("version").output().is_ok() {
        let ossl_crl_rev = Command::new("openssl")
            .args([
                "verify",
                "-crl_check",
                "-CAfile",
                bundle_dir.join("ca.pem").to_str().unwrap(),
                "-CRLfile",
                bundle_dir.join("crl.pem").to_str().unwrap(),
                alice_dir.join("alice.crt").to_str().unwrap(),
            ])
            .output()
            .unwrap();
        assert!(
            !ossl_crl_rev.status.success(),
            "openssl verify -crl_check unexpectedly accepted revoked cert!"
        );
        let combined = format!(
            "{}{}",
            String::from_utf8_lossy(&ossl_crl_rev.stdout),
            String::from_utf8_lossy(&ossl_crl_rev.stderr)
        );
        assert!(
            combined.to_lowercase().contains("revoked"),
            "expected 'revoked' in openssl output, got: {combined}"
        );

        let ossl_crl_ok = Command::new("openssl")
            .args([
                "verify",
                "-crl_check",
                "-CAfile",
                bundle_dir.join("ca.pem").to_str().unwrap(),
                "-CRLfile",
                bundle_dir.join("crl.pem").to_str().unwrap(),
                guest_dir.join("guest.crt").to_str().unwrap(),
            ])
            .output()
            .unwrap();
        assert!(
            ossl_crl_ok.status.success(),
            "openssl verify -crl_check rejected active guest cert: {}",
            String::from_utf8_lossy(&ossl_crl_ok.stderr)
        );
    }

    // 14. Delete staging scope cleanly.
    assert_ok(&run_aegis(
        &home,
        Some(&pass_other),
        &["scope", "delete", "--scope", "staging", "--yes"],
    ));
    let scopes_after = assert_ok(&run_aegis(&home, None, &["--json", "scope", "list"]));
    assert_eq!(
        serde_json::from_str::<Value>(&scopes_after).unwrap()["scopes"],
        serde_json::json!(["prod"])
    );
}
