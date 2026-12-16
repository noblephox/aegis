use std::collections::HashSet;
use std::time::{Duration as StdDuration, SystemTime, UNIX_EPOCH};

use chrono::{DateTime, Datelike, Duration, Utc};
use const_oid::db::rfc4519::{CN, O};
use const_oid::db::rfc5280::{
    ID_CE_AUTHORITY_KEY_IDENTIFIER, ID_CE_BASIC_CONSTRAINTS, ID_CE_CRL_NUMBER, ID_CE_CRL_REASONS,
    ID_CE_EXT_KEY_USAGE, ID_CE_KEY_USAGE, ID_CE_SUBJECT_ALT_NAME, ID_CE_SUBJECT_KEY_IDENTIFIER,
    ID_KP_CLIENT_AUTH,
};
use const_oid::ObjectIdentifier;
use der::asn1::{
    BitString, GeneralizedTime, Ia5String, OctetString, SetOfVec, UtcTime, Utf8StringRef,
};
use der::pem::{self, LineEnding};
use der::{Any, Decode, DecodePem, Encode, EncodePem, Tag, Tagged};
use p12_keystore::{
    Certificate as P12Cert, KeyStore, KeyStoreEntry, PrivateKey as P12Key, PrivateKeyChain,
};
use p256::ecdsa::signature::{Signer, Verifier};
use p256::ecdsa::{DerSignature, SigningKey, VerifyingKey};
use p256::pkcs8::{DecodePrivateKey, DecodePublicKey, EncodePrivateKey, EncodePublicKey};
use rand::RngCore;
use sha2::{Digest, Sha256};
use spki::{AlgorithmIdentifierOwned, SubjectPublicKeyInfoOwned};
use x509_cert::attr::AttributeTypeAndValue;
use x509_cert::crl::{CertificateList, RevokedCert, TbsCertList};
use x509_cert::ext::pkix::name::GeneralName;
use x509_cert::ext::pkix::{
    AuthorityKeyIdentifier, BasicConstraints, CrlNumber, CrlReason, ExtendedKeyUsage, KeyUsage,
    KeyUsages, SubjectAltName, SubjectKeyIdentifier,
};
use x509_cert::ext::Extension;
use x509_cert::name::{Name, RdnSequence, RelativeDistinguishedName};
use x509_cert::serial_number::SerialNumber;
use x509_cert::time::{Time, Validity};
use x509_cert::{Certificate, TbsCertificate, Version};
use zeroize::Zeroizing;

use crate::error::{AegisError, Result};
use crate::validate::validate_days;

/// Fixed Aegis custom OIDs (docs/STORAGE_AND_CRYPTO.md §4.5).
pub const OID_AEGIS_GROUPS_STR: &str = "1.3.6.1.4.1.157479520.1";
pub const OID_AEGIS_SCOPE_STR: &str = "1.3.6.1.4.1.157479520.2";

pub const OID_AEGIS_GROUPS: ObjectIdentifier = ObjectIdentifier::new_unwrap(OID_AEGIS_GROUPS_STR);
pub const OID_AEGIS_SCOPE: ObjectIdentifier = ObjectIdentifier::new_unwrap(OID_AEGIS_SCOPE_STR);

/// ECDSA with SHA-256 (RFC 5758): 1.2.840.10045.4.3.2
const OID_ECDSA_WITH_SHA256: ObjectIdentifier = ObjectIdentifier::new_unwrap("1.2.840.10045.4.3.2");

/// PBKDF2-HMAC-SHA256 iteration count for PKCS#12 encryption and MAC.
const P12_PBKDF2_ITERATIONS: u32 = 150_000;

/// Generated Scope Root CA material.
pub struct GeneratedCa {
    pub subject_cn: String,
    pub serial_hex: String,
    pub not_before: DateTime<Utc>,
    pub not_after: DateTime<Utc>,
    pub fingerprint_sha256: String,
    pub cert_pem: String,
    pub key_pem: Zeroizing<String>,
}

/// Generated client certificate + transient private key (key is never persisted in vault).
pub struct GeneratedClient {
    pub serial_hex: String,
    pub not_before: DateTime<Utc>,
    pub not_after: DateTime<Utc>,
    pub fingerprint_sha256: String,
    pub cert_pem: String,
    pub cert_der: Vec<u8>,
    pub key_pem: Zeroizing<String>,
    pub key_der: Zeroizing<Vec<u8>>,
}

/// Parsed fields extracted from any X.509 client certificate PEM.
#[derive(Debug, Clone)]
pub struct ParsedCert {
    pub serial_hex: String,
    pub subject_cn: Option<String>,
    pub subject_o: Option<String>,
    pub scope: Option<String>,
    pub groups: Option<Vec<String>>,
    pub not_before: DateTime<Utc>,
    pub not_after: DateTime<Utc>,
    pub fingerprint_sha256: String,
    pub is_ca: bool,
    pub has_digital_signature_ku: bool,
    pub has_client_auth_eku: bool,
    pub unknown_critical_extensions: Vec<String>,
    pub raw_cert: Certificate,
}

/// Entry passed to CRL builder.
pub struct RevokedEntry<'a> {
    pub serial_hex: &'a str,
    pub revoked_at: DateTime<Utc>,
    pub reason: &'a str,
}

fn ecdsa_sha256_alg() -> AlgorithmIdentifierOwned {
    AlgorithmIdentifierOwned {
        oid: OID_ECDSA_WITH_SHA256,
        parameters: None,
    }
}

fn build_subject_dn(org: &str, common_name: &str) -> Result<Name> {
    let make_rdn = |oid: ObjectIdentifier, value: &str| -> Result<RelativeDistinguishedName> {
        let utf8 = Utf8StringRef::new(value)
            .map_err(|e| AegisError::general(format!("failed to encode DN UTF8String: {e}")))?;
        let any = Any::encode_from(&utf8)
            .map_err(|e| AegisError::general(format!("failed to wrap DN value: {e}")))?;
        let atv = AttributeTypeAndValue { oid, value: any };
        let set = SetOfVec::try_from(vec![atv])
            .map_err(|e| AegisError::general(format!("failed to construct RDN set: {e}")))?;
        Ok(RelativeDistinguishedName(set))
    };

    Ok(RdnSequence(vec![
        make_rdn(O, org)?,
        make_rdn(CN, common_name)?,
    ]))
}

fn sign_tbs_certificate(tbs: TbsCertificate, signing_key: &SigningKey) -> Result<Certificate> {
    let tbs_der = tbs
        .to_der()
        .map_err(|e| AegisError::general(format!("failed to DER-encode TBS certificate: {e}")))?;
    let sig: DerSignature = signing_key.sign(&tbs_der);
    let sig_bits = BitString::from_bytes(sig.as_bytes())
        .map_err(|e| AegisError::general(format!("failed to encode certificate signature: {e}")))?;
    Ok(Certificate {
        tbs_certificate: tbs,
        signature_algorithm: ecdsa_sha256_alg(),
        signature: sig_bits,
    })
}

fn make_ext<T: Encode>(oid: ObjectIdentifier, critical: bool, value: &T) -> Result<Extension> {
    let der_bytes = value
        .to_der()
        .map_err(|e| AegisError::general(format!("failed to DER-encode extension {oid}: {e}")))?;
    make_raw_ext(oid, critical, der_bytes)
}

fn make_raw_ext(oid: ObjectIdentifier, critical: bool, der_bytes: Vec<u8>) -> Result<Extension> {
    Ok(Extension {
        extn_id: oid,
        critical,
        extn_value: OctetString::new(der_bytes)
            .map_err(|e| AegisError::general(format!("failed to wrap extension {oid}: {e}")))?,
    })
}

fn add_days_checked(base: DateTime<Utc>, days: u32) -> Result<DateTime<Utc>> {
    let delta = Duration::try_days(i64::from(days))
        .ok_or_else(|| AegisError::validation(format!("validity duration {days} days out of range")))?;
    base.checked_add_signed(delta)
        .ok_or_else(|| AegisError::validation(format!("validity duration {days} days overflows timestamp")))
}

fn ensure_ca_currently_valid(ca_cert: &Certificate, now: DateTime<Utc>) -> Result<(DateTime<Utc>, DateTime<Utc>)> {
    let ca_not_before = x509_time_to_datetime(&ca_cert.tbs_certificate.validity.not_before);
    let ca_not_after = x509_time_to_datetime(&ca_cert.tbs_certificate.validity.not_after);
    if now < ca_not_before {
        return Err(AegisError::general(format!(
            "scope Root CA is not valid until {}",
            ca_not_before.format("%Y-%m-%d %H:%M UTC")
        )));
    }
    if now > ca_not_after {
        return Err(AegisError::general(format!(
            "scope Root CA expired on {}",
            ca_not_after.format("%Y-%m-%d %H:%M UTC")
        )));
    }
    Ok((ca_not_before, ca_not_after))
}

/// Generate a fresh ECDSA P-256 Scope Root CA (`CA:TRUE, pathlen:0`).
pub fn generate_scope_ca(scope: &str, ca_days: u32) -> Result<GeneratedCa> {
    validate_days("--ca-days", ca_days)?;

    // SigningKey implements ZeroizeOnDrop internally.
    let signing_key = SigningKey::random(&mut rand::rngs::OsRng);
    let spki_doc = signing_key
        .verifying_key()
        .to_public_key_der()
        .map_err(|e| AegisError::general(format!("failed to encode CA public key: {e}")))?;
    let spki = SubjectPublicKeyInfoOwned::from_der(spki_doc.as_bytes())
        .map_err(|e| AegisError::general(format!("failed to parse CA SPKI: {e}")))?;

    let subject_cn = format!("Aegis Scope CA - {scope}");
    let subject = build_subject_dn("Aegis", &subject_cn)?;

    let now = Utc::now();
    let not_before = now - Duration::minutes(5);
    let not_after = add_days_checked(now, ca_days)?;
    let validity = make_validity(not_before, not_after)?;
    let (serial, serial_hex) = generate_serial(&[])?;

    let bc = BasicConstraints {
        ca: true,
        path_len_constraint: Some(0),
    };
    let ku = KeyUsage(KeyUsages::KeyCertSign | KeyUsages::CRLSign);
    let ski = compute_ski(&spki)?;

    let extensions = vec![
        make_ext(ID_CE_BASIC_CONSTRAINTS, true, &bc)?,
        make_ext(ID_CE_KEY_USAGE, true, &ku)?,
        make_ext(ID_CE_SUBJECT_KEY_IDENTIFIER, false, &ski)?,
    ];

    let tbs = TbsCertificate {
        version: Version::V3,
        serial_number: serial,
        signature: ecdsa_sha256_alg(),
        issuer: subject.clone(),
        validity,
        subject,
        subject_public_key_info: spki,
        issuer_unique_id: None,
        subject_unique_id: None,
        extensions: Some(extensions),
    };

    let cert = sign_tbs_certificate(tbs, &signing_key)?;
    let cert_der = cert
        .to_der()
        .map_err(|e| AegisError::general(format!("failed to encode CA DER: {e}")))?;
    let cert_pem = cert
        .to_pem(LineEnding::LF)
        .map_err(|e| AegisError::general(format!("failed to encode CA PEM: {e}")))?;
    let key_pem = signing_key
        .to_pkcs8_pem(LineEnding::LF)
        .map_err(|e| AegisError::general(format!("failed to encode CA private key PEM: {e}")))?;

    Ok(GeneratedCa {
        subject_cn,
        serial_hex,
        not_before,
        not_after,
        fingerprint_sha256: sha256_colon_hex(&cert_der),
        cert_pem,
        key_pem,
    })
}

/// Issue a fresh ECDSA P-256 client certificate signed by the Scope Root CA,
/// embedding `aegisGroups` and `aegisScope` X.509 v3 extensions.
pub fn issue_client_cert(
    ca_cert_pem: &str,
    ca_key_pem: &str,
    scope: &str,
    username: &str,
    groups: &[String],
    ttl_days: u32,
    existing_serials: &[String],
) -> Result<GeneratedClient> {
    validate_days("--days", ttl_days)?;

    let ca_cert = Certificate::from_pem(ca_cert_pem)
        .map_err(|e| AegisError::general(format!("failed to parse scope CA cert: {e}")))?;
    let ca_key = SigningKey::from_pkcs8_pem(ca_key_pem)
        .map_err(|e| AegisError::general(format!("failed to parse scope CA private key: {e}")))?;

    let now = Utc::now();
    let (_ca_not_before, ca_not_after) = ensure_ca_currently_valid(&ca_cert, now)?;
    let not_before = now - Duration::minutes(5);
    let not_after = add_days_checked(now, ttl_days)?;

    if not_after > ca_not_after {
        let remaining = (ca_not_after - now).num_days().max(0);
        return Err(AegisError::validation(format!(
            "requested certificate lifetime ({ttl_days} days, expiring {}) exceeds scope Root CA expiry ({})",
            not_after.format("%Y-%m-%d"),
            ca_not_after.format("%Y-%m-%d")
        ))
        .with_hint(format!("Pass --days <= {remaining} to fit within the CA lifetime.")));
    }

    let client_key = SigningKey::random(&mut rand::rngs::OsRng);
    let client_spki_doc = client_key
        .verifying_key()
        .to_public_key_der()
        .map_err(|e| AegisError::general(format!("failed to encode client public key: {e}")))?;
    let client_spki = SubjectPublicKeyInfoOwned::from_der(client_spki_doc.as_bytes())
        .map_err(|e| AegisError::general(format!("failed to parse client SPKI: {e}")))?;

    let subject = build_subject_dn(&format!("aegis:{scope}"), username)?;
    let validity = make_validity(not_before, not_after)?;
    let (serial, serial_hex) = generate_serial(existing_serials)?;

    let bc = BasicConstraints {
        ca: false,
        path_len_constraint: None,
    };
    let ku = KeyUsage(KeyUsages::DigitalSignature.into());
    let eku = ExtendedKeyUsage(vec![ID_KP_CLIENT_AUTH]);
    let uri = Ia5String::new(&format!("aegis://{scope}/{username}"))
        .map_err(|e| AegisError::general(format!("failed to encode SAN URI: {e}")))?;
    let san = SubjectAltName(vec![GeneralName::UniformResourceIdentifier(uri)]);
    let client_ski = compute_ski(&client_spki)?;
    let ca_ski = compute_ski(&ca_cert.tbs_certificate.subject_public_key_info)?;
    let aki = AuthorityKeyIdentifier {
        key_identifier: Some(ca_ski.0),
        authority_cert_issuer: None,
        authority_cert_serial_number: None,
    };

    let groups_der = encode_groups_der(groups)?;
    let scope_der = encode_scope_der(scope)?;

    let extensions = vec![
        make_ext(ID_CE_BASIC_CONSTRAINTS, true, &bc)?,
        make_ext(ID_CE_KEY_USAGE, true, &ku)?,
        make_ext(ID_CE_EXT_KEY_USAGE, false, &eku)?,
        make_ext(ID_CE_SUBJECT_ALT_NAME, false, &san)?,
        make_ext(ID_CE_SUBJECT_KEY_IDENTIFIER, false, &client_ski)?,
        make_ext(ID_CE_AUTHORITY_KEY_IDENTIFIER, false, &aki)?,
        make_raw_ext(OID_AEGIS_GROUPS, false, groups_der)?,
        make_raw_ext(OID_AEGIS_SCOPE, false, scope_der)?,
    ];

    let tbs = TbsCertificate {
        version: Version::V3,
        serial_number: serial,
        signature: ecdsa_sha256_alg(),
        issuer: ca_cert.tbs_certificate.subject.clone(),
        validity,
        subject,
        subject_public_key_info: client_spki,
        issuer_unique_id: None,
        subject_unique_id: None,
        extensions: Some(extensions),
    };

    let cert = sign_tbs_certificate(tbs, &ca_key)?;
    let cert_der = cert
        .to_der()
        .map_err(|e| AegisError::general(format!("failed to encode client cert DER: {e}")))?;
    let cert_pem = cert
        .to_pem(LineEnding::LF)
        .map_err(|e| AegisError::general(format!("failed to encode client cert PEM: {e}")))?;

    let key_pem = client_key
        .to_pkcs8_pem(LineEnding::LF)
        .map_err(|e| AegisError::general(format!("failed to encode client key PEM: {e}")))?;
    let key_der_doc = client_key
        .to_pkcs8_der()
        .map_err(|e| AegisError::general(format!("failed to encode client key DER: {e}")))?;
    let key_der = Zeroizing::new(key_der_doc.as_bytes().to_vec());

    Ok(GeneratedClient {
        serial_hex,
        not_before,
        not_after,
        fingerprint_sha256: sha256_colon_hex(&cert_der),
        cert_pem,
        cert_der,
        key_pem,
        key_der,
    })
}

/// Build and sign an X.509 v2 CRL (PEM) with `cRLNumber`, `authorityKeyIdentifier`,
/// and per-entry `cRLReason` extensions (omitted for `unspecified` per RFC 5280 §5.3.1).
pub fn generate_crl_pem(
    ca_cert_pem: &str,
    ca_key_pem: &str,
    crl_number: u64,
    crl_ttl_days: u32,
    revoked: &[RevokedEntry<'_>],
) -> Result<String> {
    validate_days("--crl-days", crl_ttl_days)?;

    let ca_cert = Certificate::from_pem(ca_cert_pem)
        .map_err(|e| AegisError::general(format!("failed to parse scope CA cert: {e}")))?;
    let ca_key = SigningKey::from_pkcs8_pem(ca_key_pem)
        .map_err(|e| AegisError::general(format!("failed to parse scope CA private key: {e}")))?;

    let now = Utc::now();
    ensure_ca_currently_valid(&ca_cert, now)?;
    let this_update = datetime_to_x509_time(now - Duration::minutes(5))?;
    let next_update = datetime_to_x509_time(add_days_checked(now, crl_ttl_days)?)?;
    let sig_alg = ecdsa_sha256_alg();

    let revoked_certs = if revoked.is_empty() {
        None
    } else {
        let mut list = Vec::with_capacity(revoked.len());
        for entry in revoked {
            let serial_bytes = hex::decode(entry.serial_hex).map_err(|e| {
                AegisError::general(format!("invalid revoked serial {}: {e}", entry.serial_hex))
            })?;
            let serial_number = SerialNumber::new(&serial_bytes)
                .map_err(|e| AegisError::general(format!("invalid ASN.1 serial: {e}")))?;
            let revocation_date = datetime_to_x509_time(entry.revoked_at)?;
            // RFC 5280 §5.3.1: omit reasonCode extension for `unspecified`.
            let crl_entry_extensions = parse_crl_reason(entry.reason)
                .map(|r| make_ext(ID_CE_CRL_REASONS, false, &r).map(|ext| vec![ext]))
                .transpose()?;
            list.push(RevokedCert {
                serial_number,
                revocation_date,
                crl_entry_extensions,
            });
        }
        Some(list)
    };

    let crl_num_uint = der::asn1::Uint::new(&crl_number.to_be_bytes())
        .map_err(|e| AegisError::general(format!("failed to encode cRLNumber: {e}")))?;
    let crl_num_ext = make_ext(ID_CE_CRL_NUMBER, false, &CrlNumber(crl_num_uint))?;

    let ca_ski = compute_ski(&ca_cert.tbs_certificate.subject_public_key_info)?;
    let aki_ext = make_ext(
        ID_CE_AUTHORITY_KEY_IDENTIFIER,
        false,
        &AuthorityKeyIdentifier {
            key_identifier: Some(ca_ski.0),
            authority_cert_issuer: None,
            authority_cert_serial_number: None,
        },
    )?;

    let tbs_cert_list = TbsCertList {
        version: Version::V2,
        signature: sig_alg.clone(),
        issuer: ca_cert.tbs_certificate.subject.clone(),
        this_update,
        next_update: Some(next_update),
        revoked_certificates: revoked_certs,
        crl_extensions: Some(vec![aki_ext, crl_num_ext]),
    };

    let tbs_der = tbs_cert_list
        .to_der()
        .map_err(|e| AegisError::general(format!("failed to encode TBS CRL: {e}")))?;
    let sig: DerSignature = ca_key.sign(&tbs_der);
    let sig_bits = BitString::from_bytes(sig.as_bytes())
        .map_err(|e| AegisError::general(format!("failed to encode CRL signature bits: {e}")))?;

    let crl = CertificateList {
        tbs_cert_list,
        signature_algorithm: sig_alg,
        signature: sig_bits,
    };

    let crl_der = crl
        .to_der()
        .map_err(|e| AegisError::general(format!("failed to encode CRL DER: {e}")))?;
    pem::encode_string("X509 CRL", LineEnding::LF, &crl_der)
        .map_err(|e| AegisError::general(format!("failed to encode CRL PEM: {e}")))
}

/// Export a modern PBES2 (AES-256-CBC + PBKDF2-HMAC-SHA256, 150k iterations) PKCS#12
/// archive containing the client certificate, client private key, and Scope Root CA certificate.
pub fn build_pkcs12(
    friendly_name: &str,
    client_cert_der: &[u8],
    client_key_pkcs8_der: &[u8],
    ca_cert_pem: &str,
    passphrase: &str,
) -> Result<Zeroizing<Vec<u8>>> {
    let ca_cert = Certificate::from_pem(ca_cert_pem)
        .map_err(|e| AegisError::general(format!("failed to parse CA cert for PKCS#12: {e}")))?;
    let ca_der = ca_cert
        .to_der()
        .map_err(|e| AegisError::general(format!("failed to encode CA DER for PKCS#12: {e}")))?;

    let leaf = P12Cert::from_der(client_cert_der)
        .map_err(|e| AegisError::general(format!("failed to wrap client cert for PKCS#12: {e}")))?;
    let ca = P12Cert::from_der(&ca_der)
        .map_err(|e| AegisError::general(format!("failed to wrap CA cert for PKCS#12: {e}")))?;
    let key = P12Key::from_der(client_key_pkcs8_der)
        .map_err(|e| AegisError::general(format!("failed to wrap client key for PKCS#12: {e}")))?;

    let local_key_id = Sha256::digest(client_cert_der);
    let chain = PrivateKeyChain::new(local_key_id.as_slice(), key, [leaf, ca]);

    let mut ks = KeyStore::new();
    ks.add_entry(friendly_name, KeyStoreEntry::PrivateKeyChain(chain));

    let bytes = ks
        .writer(passphrase)
        .encryption_iterations(P12_PBKDF2_ITERATIONS)
        .mac_iterations(P12_PBKDF2_ITERATIONS)
        .write()
        .map_err(|e| AegisError::general(format!("failed to build PKCS#12 bundle: {e}")))?;
    Ok(Zeroizing::new(bytes))
}

/// Parse an X.509 PEM certificate and extract Aegis claims and metadata strictly.
pub fn parse_cert_pem(pem_str: &str) -> Result<ParsedCert> {
    let cert = Certificate::from_pem(pem_str)
        .map_err(|e| AegisError::general(format!("invalid X.509 PEM certificate: {e}")))?;
    let cert_der = cert
        .to_der()
        .map_err(|e| AegisError::general(format!("failed to re-encode certificate DER: {e}")))?;

    let serial_hex = format_serial_hex(&cert.tbs_certificate.serial_number);
    let subject_cn = extract_single_rdn_attr(&cert.tbs_certificate.subject, CN, "CommonName")?;
    let subject_o = extract_rdn_attr(&cert.tbs_certificate.subject, O)?;

    let not_before = x509_time_to_datetime(&cert.tbs_certificate.validity.not_before);
    let not_after = x509_time_to_datetime(&cert.tbs_certificate.validity.not_after);

    let mut is_ca = false;
    let mut has_digital_signature_ku = false;
    let mut has_client_auth_eku = false;
    let mut scope: Option<String> = None;
    let mut groups: Option<Vec<String>> = None;
    let mut unknown_critical_extensions: Vec<String> = Vec::new();
    let mut seen_oids: HashSet<ObjectIdentifier> = HashSet::new();

    if let Some(exts) = &cert.tbs_certificate.extensions {
        for ext in exts {
            if !seen_oids.insert(ext.extn_id) {
                return Err(AegisError::general(format!(
                    "malformed certificate: duplicate X.509 extension {}",
                    ext.extn_id
                )));
            }

            if ext.extn_id == ID_CE_BASIC_CONSTRAINTS {
                let bc = BasicConstraints::from_der(ext.extn_value.as_bytes()).map_err(|e| {
                    AegisError::general(format!("malformed BasicConstraints extension: {e}"))
                })?;
                is_ca = bc.ca;
            } else if ext.extn_id == ID_CE_KEY_USAGE {
                let ku = KeyUsage::from_der(ext.extn_value.as_bytes()).map_err(|e| {
                    AegisError::general(format!("malformed KeyUsage extension: {e}"))
                })?;
                has_digital_signature_ku = ku.0.contains(KeyUsages::DigitalSignature);
            } else if ext.extn_id == ID_CE_EXT_KEY_USAGE {
                let eku = ExtendedKeyUsage::from_der(ext.extn_value.as_bytes()).map_err(|e| {
                    AegisError::general(format!("malformed ExtendedKeyUsage extension: {e}"))
                })?;
                has_client_auth_eku = eku.0.contains(&ID_KP_CLIENT_AUTH);
            } else if ext.extn_id == OID_AEGIS_SCOPE {
                scope = Some(decode_scope_der(ext.extn_value.as_bytes())?);
            } else if ext.extn_id == OID_AEGIS_GROUPS {
                groups = Some(decode_groups_der(ext.extn_value.as_bytes())?);
            } else if matches!(
                ext.extn_id,
                ID_CE_SUBJECT_ALT_NAME
                    | ID_CE_SUBJECT_KEY_IDENTIFIER
                    | ID_CE_AUTHORITY_KEY_IDENTIFIER
            ) {
                // Recognized standard extensions.
            } else if ext.critical {
                unknown_critical_extensions.push(ext.extn_id.to_string());
            }
        }
    }

    Ok(ParsedCert {
        serial_hex,
        subject_cn,
        subject_o,
        scope,
        groups,
        not_before,
        not_after,
        fingerprint_sha256: sha256_colon_hex(&cert_der),
        is_ca,
        has_digital_signature_ku,
        has_client_auth_eku,
        unknown_critical_extensions,
        raw_cert: cert,
    })
}

/// Cryptographically verify that `client_cert` was signed by `ca_cert_pem` using ECDSA-SHA256
/// and that its outer and inner signature algorithm identifiers match.
pub fn verify_cert_signature(client_cert: &Certificate, ca_cert_pem: &str) -> Result<bool> {
    let expected_alg = ecdsa_sha256_alg();
    if client_cert.signature_algorithm != expected_alg
        || client_cert.tbs_certificate.signature != expected_alg
    {
        return Ok(false);
    }

    let ca_cert = Certificate::from_pem(ca_cert_pem)
        .map_err(|e| AegisError::general(format!("failed to parse scope CA cert: {e}")))?;

    if client_cert.tbs_certificate.issuer != ca_cert.tbs_certificate.subject {
        return Ok(false);
    }

    let ca_spki_der = ca_cert
        .tbs_certificate
        .subject_public_key_info
        .to_der()
        .map_err(|e| AegisError::general(format!("failed to encode CA SPKI: {e}")))?;
    let verifying_key = VerifyingKey::from_sec1_bytes(
        ca_cert
            .tbs_certificate
            .subject_public_key_info
            .subject_public_key
            .raw_bytes(),
    )
    .or_else(|_| VerifyingKey::from_public_key_der(&ca_spki_der))
    .map_err(|e| AegisError::general(format!("failed to load CA verifying key: {e}")))?;

    let tbs_der = client_cert
        .tbs_certificate
        .to_der()
        .map_err(|e| AegisError::general(format!("failed to encode client TBS cert: {e}")))?;
    let sig_bytes = client_cert.signature.raw_bytes();
    let Ok(sig) = DerSignature::from_bytes(sig_bytes) else {
        return Ok(false);
    };

    Ok(verifying_key.verify(&tbs_der, &sig).is_ok())
}

// --- ASN.1 encoding / decoding helpers ---

fn encode_groups_der(groups: &[String]) -> Result<Vec<u8>> {
    groups
        .to_vec()
        .to_der()
        .map_err(|e| AegisError::general(format!("failed to DER-encode aegisGroups: {e}")))
}

fn decode_groups_der(bytes: &[u8]) -> Result<Vec<String>> {
    Vec::<String>::from_der(bytes)
        .map_err(|e| AegisError::general(format!("failed to DER-decode aegisGroups extension: {e}")))
}

fn encode_scope_der(scope: &str) -> Result<Vec<u8>> {
    let s = Utf8StringRef::new(scope)
        .map_err(|e| AegisError::general(format!("failed to build UTF8String for scope: {e}")))?;
    s.to_der()
        .map_err(|e| AegisError::general(format!("failed to DER-encode aegisScope: {e}")))
}

fn decode_scope_der(bytes: &[u8]) -> Result<String> {
    let s = Utf8StringRef::from_der(bytes)
        .map_err(|e| AegisError::general(format!("failed to DER-decode aegisScope extension: {e}")))?;
    Ok(s.as_str().to_string())
}

fn compute_ski(spki: &SubjectPublicKeyInfoOwned) -> Result<SubjectKeyIdentifier> {
    // RFC 7093 method 1: 160-bit truncated SHA-256 of subjectPublicKey BIT STRING value.
    let digest = Sha256::digest(spki.subject_public_key.raw_bytes());
    let octets = OctetString::new(&digest[..20])
        .map_err(|e| AegisError::general(format!("failed to build SKI: {e}")))?;
    Ok(SubjectKeyIdentifier(octets))
}

fn generate_serial(existing: &[String]) -> Result<(SerialNumber, String)> {
    for _ in 0..64 {
        let mut buf = [0u8; 16];
        rand::rngs::OsRng.fill_bytes(&mut buf);
        buf[0] = (buf[0] & 0x7f) | 0x10;
        let hex_str = hex::encode(buf);
        if !existing.iter().any(|s| s == &hex_str) {
            let serial = SerialNumber::new(&buf)
                .map_err(|e| AegisError::general(format!("failed to build ASN.1 serial: {e}")))?;
            return Ok((serial, hex_str));
        }
    }
    Err(AegisError::general("failed to generate unique serial number"))
}

fn format_serial_hex(serial: &SerialNumber) -> String {
    let bytes = serial.as_bytes();
    let trimmed = if bytes.len() > 1 && bytes[0] == 0x00 {
        &bytes[1..]
    } else {
        bytes
    };
    hex::encode(trimmed)
}

fn make_validity(not_before: DateTime<Utc>, not_after: DateTime<Utc>) -> Result<Validity> {
    Ok(Validity {
        not_before: datetime_to_x509_time(not_before)?,
        not_after: datetime_to_x509_time(not_after)?,
    })
}

/// RFC 5280 §4.1.2.5 & §5.1.2.4: dates through 2049 MUST use `UTCTime`,
/// and dates in 2050 and later MUST use `GeneralizedTime`.
pub(crate) fn datetime_to_x509_time(dt: DateTime<Utc>) -> Result<Time> {
    let secs = u64::try_from(dt.timestamp())
        .map_err(|_| AegisError::general("timestamp before UNIX epoch"))?;
    let st = UNIX_EPOCH + StdDuration::from_secs(secs);
    if dt.year() <= 2049 {
        let utc = UtcTime::from_system_time(st)
            .map_err(|e| AegisError::general(format!("failed to encode UTCTime: {e}")))?;
        Ok(Time::UtcTime(utc))
    } else {
        let gen_time = GeneralizedTime::from_system_time(st)
            .map_err(|e| AegisError::general(format!("failed to encode GeneralizedTime: {e}")))?;
        Ok(Time::GeneralTime(gen_time))
    }
}

fn x509_time_to_datetime(t: &Time) -> DateTime<Utc> {
    let st: SystemTime = t.to_system_time();
    DateTime::<Utc>::from(st)
}

fn parse_crl_reason(reason: &str) -> Option<CrlReason> {
    match reason {
        "key_compromise" => Some(CrlReason::KeyCompromise),
        "affiliation_changed" => Some(CrlReason::AffiliationChanged),
        "superseded" => Some(CrlReason::Superseded),
        "cessation_of_operation" => Some(CrlReason::CessationOfOperation),
        _ => None, // RFC 5280 §5.3.1: omit reasonCode for unspecified
    }
}

fn extract_single_rdn_attr(
    name: &Name,
    oid: ObjectIdentifier,
    label: &str,
) -> Result<Option<String>> {
    let mut found: Option<String> = None;
    for rdn in &name.0 {
        for atv in rdn.0.iter() {
            if atv.oid == oid {
                if found.is_some() {
                    return Err(AegisError::general(format!(
                        "malformed certificate: multiple Subject {label} attributes"
                    )));
                }
                found = Some(decode_directory_string(&atv.value)?);
            }
        }
    }
    Ok(found)
}

fn extract_rdn_attr(name: &Name, oid: ObjectIdentifier) -> Result<Option<String>> {
    for rdn in &name.0 {
        for atv in rdn.0.iter() {
            if atv.oid == oid {
                let decoded = decode_directory_string(&atv.value)?;
                return Ok(Some(decoded));
            }
        }
    }
    Ok(None)
}

fn decode_directory_string(any: &Any) -> Result<String> {
    match any.tag() {
        Tag::Utf8String | Tag::PrintableString | Tag::Ia5String | Tag::TeletexString => {
            std::str::from_utf8(any.value())
                .map(|s| s.to_string())
                .map_err(|e| AegisError::general(format!("invalid UTF-8 in DN attribute: {e}")))
        }
        Tag::BmpString => {
            let (pairs, rem) = any.value().as_chunks::<2>();
            if !rem.is_empty() {
                return Err(AegisError::general("invalid odd-length BMPString in DN"));
            }
            let units: Vec<u16> = pairs.iter().map(|&pair| u16::from_be_bytes(pair)).collect();
            String::from_utf16(&units)
                .map_err(|e| AegisError::general(format!("invalid UTF-16 BMPString in DN: {e}")))
        }
        other => Err(AegisError::general(format!(
            "unsupported ASN.1 string tag {other:?} in DN attribute"
        ))),
    }
}

pub fn sha256_colon_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    digest
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect::<Vec<_>>()
        .join(":")
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    #[test]
    fn rfc5280_utc_vs_generalized_time() {
        let pre_2050 = Utc.with_ymd_and_hms(2049, 12, 31, 23, 59, 59).unwrap();
        let in_2050 = Utc.with_ymd_and_hms(2050, 1, 1, 0, 0, 0).unwrap();
        assert!(matches!(
            datetime_to_x509_time(pre_2050).unwrap(),
            Time::UtcTime(_)
        ));
        assert!(matches!(
            datetime_to_x509_time(in_2050).unwrap(),
            Time::GeneralTime(_)
        ));
    }

    #[test]
    fn ca_client_crl_p12_roundtrip() {
        let ca = generate_scope_ca("prod", 3650).unwrap();
        let ca_cert = Certificate::from_pem(&ca.cert_pem).unwrap();
        assert!(matches!(
            ca_cert.tbs_certificate.validity.not_before,
            Time::UtcTime(_)
        ));
        assert!(matches!(
            ca_cert.tbs_certificate.validity.not_after,
            Time::UtcTime(_)
        ));

        let client = issue_client_cert(
            &ca.cert_pem,
            &ca.key_pem,
            "prod",
            "alice",
            &["admin".into(), "ops".into()],
            90,
            std::slice::from_ref(&ca.serial_hex),
        )
        .unwrap();

        let parsed = parse_cert_pem(&client.cert_pem).unwrap();
        assert_eq!(parsed.subject_cn.as_deref(), Some("alice"));
        assert_eq!(parsed.subject_o.as_deref(), Some("aegis:prod"));
        assert_eq!(parsed.scope.as_deref(), Some("prod"));
        assert_eq!(
            parsed.groups.as_deref(),
            Some(&["admin".to_string(), "ops".to_string()][..])
        );
        assert_eq!(parsed.serial_hex, client.serial_hex);
        assert!(!parsed.is_ca);
        assert!(parsed.has_digital_signature_ku);
        assert!(parsed.has_client_auth_eku);
        assert!(parsed.unknown_critical_extensions.is_empty());
        assert!(verify_cert_signature(&parsed.raw_cert, &ca.cert_pem).unwrap());

        // Different CA must NOT verify this client cert.
        let other_ca = generate_scope_ca("staging", 3650).unwrap();
        assert!(!verify_cert_signature(&parsed.raw_cert, &other_ca.cert_pem).unwrap());

        // Client lifetime exceeding CA expiry must be rejected.
        let ca_short = generate_scope_ca("short", 30).unwrap();
        let err = issue_client_cert(
            &ca_short.cert_pem,
            &ca_short.key_pem,
            "short",
            "bob",
            &[],
            90,
            &[],
        )
        .err()
        .expect("expected lifetime > CA expiry to fail");
        assert_eq!(err.code, crate::error::ExitCode::Validation);

        // CRL generation (empty, unspecified omits reasonCode, key_compromise includes reasonCode).
        let empty_crl = generate_crl_pem(&ca.cert_pem, &ca.key_pem, 1, 365, &[]).unwrap();
        assert!(empty_crl.contains("BEGIN X509 CRL"));

        let rev_crl = generate_crl_pem(
            &ca.cert_pem,
            &ca.key_pem,
            2,
            365,
            &[
                RevokedEntry {
                    serial_hex: &client.serial_hex,
                    revoked_at: Utc::now(),
                    reason: "key_compromise",
                },
                RevokedEntry {
                    serial_hex: "11223344556677889900aabbccddeeff",
                    revoked_at: Utc::now(),
                    reason: "unspecified",
                },
            ],
        )
        .unwrap();
        let (label, crl_der) = pem::decode_vec(rev_crl.as_bytes()).unwrap();
        assert_eq!(label, "X509 CRL");
        let parsed_crl = CertificateList::from_der(&crl_der).unwrap();
        let rev_list = parsed_crl.tbs_cert_list.revoked_certificates.unwrap();
        assert_eq!(rev_list.len(), 2);
        assert!(rev_list[0].crl_entry_extensions.is_some());
        assert!(rev_list[1].crl_entry_extensions.is_none());

        // PKCS#12 generation + roundtrip read back.
        let p12_bytes = build_pkcs12(
            "alice (aegis:prod)",
            &client.cert_der,
            &client.key_der,
            &ca.cert_pem,
            "test-p12-pass",
        )
        .unwrap();
        let ks = KeyStore::from_pkcs12(
            &p12_bytes,
            "test-p12-pass",
            p12_keystore::Pkcs12ImportPolicy::Strict,
        )
        .unwrap();
        let (alias, chain) = ks.private_key_chain().unwrap();
        assert_eq!(alias, "alice (aegis:prod)");
        assert_eq!(chain.certs().len(), 2);
    }

    #[test]
    fn unknown_critical_extension_is_flagged() {
        let ca = generate_scope_ca("prod", 365).unwrap();
        let ca_cert = Certificate::from_pem(&ca.cert_pem).unwrap();
        let ca_key = SigningKey::from_pkcs8_pem(&ca.key_pem).unwrap();
        let client_key = SigningKey::random(&mut rand::rngs::OsRng);
        let spki_doc = client_key.verifying_key().to_public_key_der().unwrap();
        let spki = SubjectPublicKeyInfoOwned::from_der(spki_doc.as_bytes()).unwrap();
        let (serial, _) = generate_serial(&[]).unwrap();
        let now = Utc::now();
        let tbs = TbsCertificate {
            version: Version::V3,
            serial_number: serial,
            signature: ecdsa_sha256_alg(),
            issuer: ca_cert.tbs_certificate.subject.clone(),
            validity: make_validity(now - Duration::minutes(5), now + Duration::days(10)).unwrap(),
            subject: build_subject_dn("aegis:prod", "mallory").unwrap(),
            subject_public_key_info: spki,
            issuer_unique_id: None,
            subject_unique_id: None,
            extensions: Some(vec![make_raw_ext(
                ObjectIdentifier::new_unwrap("1.3.6.1.4.1.157479520.99"),
                true,
                vec![0x05, 0x00],
            )
            .unwrap()]),
        };
        let cert = sign_tbs_certificate(tbs, &ca_key).unwrap();
        let pem = cert.to_pem(LineEnding::LF).unwrap();
        let parsed = parse_cert_pem(&pem).unwrap();
        assert_eq!(
            parsed.unknown_critical_extensions,
            vec!["1.3.6.1.4.1.157479520.99"]
        );
    }

    #[test]
    fn bmp_string_dn_decodes_cleanly() {
        // "alice" as UTF-16BE BMPString
        let utf16_be: Vec<u8> = "alice".encode_utf16().flat_map(u16::to_be_bytes).collect();
        let any = Any::new(Tag::BmpString, utf16_be).unwrap();
        assert_eq!(decode_directory_string(&any).unwrap(), "alice");
    }

    #[test]
    fn empty_groups_roundtrip() {
        let ca = generate_scope_ca("prod", 365).unwrap();
        let client =
            issue_client_cert(&ca.cert_pem, &ca.key_pem, "prod", "guest", &[], 30, &[]).unwrap();
        let parsed = parse_cert_pem(&client.cert_pem).unwrap();
        assert_eq!(parsed.groups.as_deref(), Some(&[][..]));
    }
}
