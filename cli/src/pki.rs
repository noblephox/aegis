use std::str::FromStr;
use std::time::{Duration as StdDuration, SystemTime, UNIX_EPOCH};

use chrono::{DateTime, Duration, Utc};
use const_oid::db::rfc5280::{
    ID_CE_AUTHORITY_KEY_IDENTIFIER, ID_CE_BASIC_CONSTRAINTS, ID_CE_CRL_NUMBER, ID_CE_CRL_REASONS,
    ID_CE_EXT_KEY_USAGE, ID_CE_KEY_USAGE, ID_CE_SUBJECT_ALT_NAME, ID_CE_SUBJECT_KEY_IDENTIFIER,
    ID_KP_CLIENT_AUTH,
};
use const_oid::ObjectIdentifier;
use der::asn1::{BitString, Ia5String, OctetString, Utf8StringRef};
use der::pem::{self, LineEnding};
use der::{Decode, DecodePem, Encode, EncodePem};
use p12_keystore::{
    Certificate as P12Cert, KeyStore, KeyStoreEntry, PrivateKey as P12Key, PrivateKeyChain,
};
use p256::ecdsa::signature::{Signer, Verifier};
use p256::ecdsa::{DerSignature, SigningKey, VerifyingKey};
use p256::pkcs8::{DecodePrivateKey, DecodePublicKey, EncodePrivateKey, EncodePublicKey};
use rand::RngCore;
use sha2::{Digest, Sha256};
use spki::{AlgorithmIdentifierOwned, SubjectPublicKeyInfoOwned};
use x509_cert::crl::{CertificateList, RevokedCert, TbsCertList};
use x509_cert::ext::pkix::name::GeneralName;
use x509_cert::ext::pkix::{
    AuthorityKeyIdentifier, BasicConstraints, CrlNumber, CrlReason, ExtendedKeyUsage, KeyUsage,
    KeyUsages, SubjectAltName, SubjectKeyIdentifier,
};
use x509_cert::ext::Extension;
use x509_cert::name::Name;
use x509_cert::serial_number::SerialNumber;
use x509_cert::time::{Time, Validity};
use x509_cert::{Certificate, TbsCertificate, Version};
use zeroize::Zeroizing;

use crate::error::{AegisError, Result};

/// Fixed Aegis custom OIDs (docs/STORAGE_AND_CRYPTO.md §4.5).
pub const OID_AEGIS_GROUPS_STR: &str = "1.3.6.1.4.1.157479520.1";
pub const OID_AEGIS_SCOPE_STR: &str = "1.3.6.1.4.1.157479520.2";

pub const OID_AEGIS_GROUPS: ObjectIdentifier = ObjectIdentifier::new_unwrap(OID_AEGIS_GROUPS_STR);
pub const OID_AEGIS_SCOPE: ObjectIdentifier = ObjectIdentifier::new_unwrap(OID_AEGIS_SCOPE_STR);

/// ECDSA with SHA-256 (RFC 5758): 1.2.840.10045.4.3.2
const OID_ECDSA_WITH_SHA256: ObjectIdentifier = ObjectIdentifier::new_unwrap("1.2.840.10045.4.3.2");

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
    pub has_client_auth_eku: bool,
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

/// Generate a fresh ECDSA P-256 Scope Root CA (`CA:TRUE, pathlen:0`).
pub fn generate_scope_ca(scope: &str, ca_days: u32) -> Result<GeneratedCa> {
    // SigningKey implements ZeroizeOnDrop internally.
    let signing_key = SigningKey::random(&mut rand::rngs::OsRng);
    let spki_doc = signing_key
        .verifying_key()
        .to_public_key_der()
        .map_err(|e| AegisError::general(format!("failed to encode CA public key: {e}")))?;
    let spki = SubjectPublicKeyInfoOwned::from_der(spki_doc.as_bytes())
        .map_err(|e| AegisError::general(format!("failed to parse CA SPKI: {e}")))?;

    let subject_cn = format!("Aegis Scope CA - {scope}");
    let subject = Name::from_str(&format!("CN={subject_cn},O=Aegis"))
        .map_err(|e| AegisError::general(format!("failed to build CA subject DN: {e}")))?;

    let now = Utc::now();
    let not_before = now - Duration::minutes(5);
    let not_after = now + Duration::days(i64::from(ca_days));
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
    let ca_cert = Certificate::from_pem(ca_cert_pem)
        .map_err(|e| AegisError::general(format!("failed to parse scope CA cert: {e}")))?;
    let ca_key = SigningKey::from_pkcs8_pem(ca_key_pem)
        .map_err(|e| AegisError::general(format!("failed to parse scope CA private key: {e}")))?;

    let client_key = SigningKey::random(&mut rand::rngs::OsRng);
    let client_spki_doc = client_key
        .verifying_key()
        .to_public_key_der()
        .map_err(|e| AegisError::general(format!("failed to encode client public key: {e}")))?;
    let client_spki = SubjectPublicKeyInfoOwned::from_der(client_spki_doc.as_bytes())
        .map_err(|e| AegisError::general(format!("failed to parse client SPKI: {e}")))?;

    let subject = Name::from_str(&format!("CN={username},O=aegis:{scope}"))
        .map_err(|e| AegisError::general(format!("failed to build client subject DN: {e}")))?;

    let now = Utc::now();
    let not_before = now - Duration::minutes(5);
    let not_after = now + Duration::days(i64::from(ttl_days));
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
/// and per-entry `cRLReason` extensions.
pub fn generate_crl_pem(
    ca_cert_pem: &str,
    ca_key_pem: &str,
    crl_number: u64,
    crl_ttl_days: u32,
    revoked: &[RevokedEntry<'_>],
) -> Result<String> {
    let ca_cert = Certificate::from_pem(ca_cert_pem)
        .map_err(|e| AegisError::general(format!("failed to parse scope CA cert: {e}")))?;
    let ca_key = SigningKey::from_pkcs8_pem(ca_key_pem)
        .map_err(|e| AegisError::general(format!("failed to parse scope CA private key: {e}")))?;

    let now = Utc::now();
    let this_update = datetime_to_x509_time(now - Duration::minutes(5))?;
    let next_update = datetime_to_x509_time(now + Duration::days(i64::from(crl_ttl_days)))?;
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
            let reason_enum = parse_crl_reason(entry.reason);
            let reason_ext = make_ext(ID_CE_CRL_REASONS, false, &reason_enum)?;
            list.push(RevokedCert {
                serial_number,
                revocation_date,
                crl_entry_extensions: Some(vec![reason_ext]),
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

/// Export a modern PBES2 (AES-256-CBC + HMAC-SHA256) PKCS#12 archive containing
/// the client certificate, client private key, and Scope Root CA certificate.
pub fn build_pkcs12(
    friendly_name: &str,
    client_cert_der: &[u8],
    client_key_pkcs8_der: &[u8],
    ca_cert_pem: &str,
    passphrase: &str,
) -> Result<Vec<u8>> {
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

    ks.writer(passphrase)
        .write()
        .map_err(|e| AegisError::general(format!("failed to build PKCS#12 bundle: {e}")))
}

/// Parse an X.509 PEM certificate and extract Aegis claims and metadata.
pub fn parse_cert_pem(pem_str: &str) -> Result<ParsedCert> {
    let cert = Certificate::from_pem(pem_str)
        .map_err(|e| AegisError::general(format!("invalid X.509 PEM certificate: {e}")))?;
    let cert_der = cert
        .to_der()
        .map_err(|e| AegisError::general(format!("failed to re-encode certificate DER: {e}")))?;

    let serial_hex = format_serial_hex(&cert.tbs_certificate.serial_number);
    let subject_cn = extract_rdn_attr(&cert.tbs_certificate.subject, const_oid::db::rfc4519::CN);
    let subject_o = extract_rdn_attr(&cert.tbs_certificate.subject, const_oid::db::rfc4519::O);

    let not_before = x509_time_to_datetime(&cert.tbs_certificate.validity.not_before);
    let not_after = x509_time_to_datetime(&cert.tbs_certificate.validity.not_after);

    let mut is_ca = false;
    let mut has_client_auth_eku = false;
    let mut scope: Option<String> = None;
    let mut groups: Option<Vec<String>> = None;

    if let Some(exts) = &cert.tbs_certificate.extensions {
        for ext in exts {
            if ext.extn_id == ID_CE_BASIC_CONSTRAINTS {
                if let Ok(bc) = BasicConstraints::from_der(ext.extn_value.as_bytes()) {
                    is_ca = bc.ca;
                }
            } else if ext.extn_id == ID_CE_EXT_KEY_USAGE {
                if let Ok(eku) = ExtendedKeyUsage::from_der(ext.extn_value.as_bytes()) {
                    has_client_auth_eku = eku.0.contains(&ID_KP_CLIENT_AUTH);
                }
            } else if ext.extn_id == OID_AEGIS_SCOPE {
                scope = Some(decode_scope_der(ext.extn_value.as_bytes())?);
            } else if ext.extn_id == OID_AEGIS_GROUPS {
                groups = Some(decode_groups_der(ext.extn_value.as_bytes())?);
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
        has_client_auth_eku,
        raw_cert: cert,
    })
}

/// Cryptographically verify that `client_cert` was signed by `ca_cert_pem` (ECDSA P-256).
pub fn verify_cert_signature(client_cert: &Certificate, ca_cert_pem: &str) -> Result<bool> {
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
    // Encodes directly as ASN.1 `SEQUENCE OF UTF8String`.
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
        // Ensure positive 128-bit ASN.1 INTEGER with non-zero MSB so DER length is always 16 bytes.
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

fn datetime_to_x509_time(dt: DateTime<Utc>) -> Result<Time> {
    let secs = u64::try_from(dt.timestamp())
        .map_err(|_| AegisError::general("timestamp before UNIX epoch"))?;
    let st = UNIX_EPOCH + StdDuration::from_secs(secs);
    Time::try_from(st)
        .map_err(|e| AegisError::general(format!("failed to encode X.509 time: {e}")))
}

fn x509_time_to_datetime(t: &Time) -> DateTime<Utc> {
    let st: SystemTime = t.to_system_time();
    DateTime::<Utc>::from(st)
}

fn parse_crl_reason(reason: &str) -> CrlReason {
    match reason {
        "key_compromise" => CrlReason::KeyCompromise,
        "affiliation_changed" => CrlReason::AffiliationChanged,
        "superseded" => CrlReason::Superseded,
        "cessation_of_operation" => CrlReason::CessationOfOperation,
        _ => CrlReason::Unspecified,
    }
}

fn extract_rdn_attr(name: &Name, oid: ObjectIdentifier) -> Option<String> {
    for rdn in &name.0 {
        for atv in rdn.0.iter() {
            if atv.oid == oid {
                if let Ok(s) = std::str::from_utf8(atv.value.value()) {
                    return Some(s.to_string());
                }
            }
        }
    }
    None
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

    #[test]
    fn ca_client_crl_p12_roundtrip() {
        let ca = generate_scope_ca("prod", 3650).unwrap();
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
        assert!(parsed.has_client_auth_eku);
        assert!(verify_cert_signature(&parsed.raw_cert, &ca.cert_pem).unwrap());

        // Different CA must NOT verify this client cert.
        let other_ca = generate_scope_ca("staging", 3650).unwrap();
        assert!(!verify_cert_signature(&parsed.raw_cert, &other_ca.cert_pem).unwrap());

        // CRL generation (empty + with 1 revoked entry).
        let empty_crl = generate_crl_pem(&ca.cert_pem, &ca.key_pem, 1, 365, &[]).unwrap();
        assert!(empty_crl.contains("BEGIN X509 CRL"));

        let rev_crl = generate_crl_pem(
            &ca.cert_pem,
            &ca.key_pem,
            2,
            365,
            &[RevokedEntry {
                serial_hex: &client.serial_hex,
                revoked_at: Utc::now(),
                reason: "key_compromise",
            }],
        )
        .unwrap();
        let (label, crl_der) = pem::decode_vec(rev_crl.as_bytes()).unwrap();
        assert_eq!(label, "X509 CRL");
        let parsed_crl = CertificateList::from_der(&crl_der).unwrap();
        assert_eq!(
            parsed_crl.tbs_cert_list.revoked_certificates.unwrap().len(),
            1
        );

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
    fn empty_groups_roundtrip() {
        let ca = generate_scope_ca("prod", 365).unwrap();
        let client =
            issue_client_cert(&ca.cert_pem, &ca.key_pem, "prod", "guest", &[], 30, &[]).unwrap();
        let parsed = parse_cert_pem(&client.cert_pem).unwrap();
        assert_eq!(parsed.groups.as_deref(), Some(&[][..]));
    }
}
