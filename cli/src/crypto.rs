use argon2::{Algorithm, Argon2, Params, Version};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use chacha20poly1305::aead::{Aead, KeyInit, Payload};
use chacha20poly1305::{XChaCha20Poly1305, XNonce};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

use crate::error::{AegisError, Result};

pub const VAULT_FORMAT: &str = "aegis-vault";
pub const VAULT_VERSION: u32 = 1;

pub const KDF_ALGORITHM: &str = "argon2id";
pub const KDF_M_COST_KIB: u32 = 65_536; // 64 MiB
pub const KDF_T_COST: u32 = 3;
pub const KDF_P_COST: u32 = 1;
pub const KDF_SALT_LEN: usize = 16;

// Sanity bounds on KDF header parameters to prevent DoS from tampered vault files.
const MIN_M_COST_KIB: u32 = 1024;
const MAX_M_COST_KIB: u32 = 1_048_576; // 1 GiB
const MIN_T_COST: u32 = 1;
const MAX_T_COST: u32 = 64;
const MIN_P_COST: u32 = 1;
const MAX_P_COST: u32 = 16;

pub const CIPHER_ALGORITHM: &str = "xchacha20-poly1305";
pub const NONCE_LEN: usize = 24;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VaultEnvelope {
    pub format: String,
    pub version: u32,
    pub kdf: KdfParams,
    pub cipher: CipherParams,
    pub ciphertext_b64: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KdfParams {
    pub algorithm: String,
    pub m_cost_kib: u32,
    pub t_cost: u32,
    pub p_cost: u32,
    pub salt_b64: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CipherParams {
    pub algorithm: String,
    pub nonce_b64: String,
}

/// Encrypt plaintext vault bytes into a versioned `VaultEnvelope` using
/// Argon2id (fresh 16-byte salt) + XChaCha20-Poly1305 (fresh 24-byte nonce)
/// with canonical AAD binding the format version, scope name, and KDF parameters.
pub fn encrypt_vault(scope: &str, passphrase: &str, plaintext: &[u8]) -> Result<VaultEnvelope> {
    encrypt_vault_with_kdf(
        scope,
        passphrase,
        plaintext,
        KDF_M_COST_KIB,
        KDF_T_COST,
        KDF_P_COST,
    )
}

pub(crate) fn encrypt_vault_with_kdf(
    scope: &str,
    passphrase: &str,
    plaintext: &[u8],
    m_cost_kib: u32,
    t_cost: u32,
    p_cost: u32,
) -> Result<VaultEnvelope> {
    let mut salt = [0u8; KDF_SALT_LEN];
    rand::rngs::OsRng.fill_bytes(&mut salt);
    let salt_b64 = URL_SAFE_NO_PAD.encode(salt);

    let mut nonce_bytes = [0u8; NONCE_LEN];
    rand::rngs::OsRng.fill_bytes(&mut nonce_bytes);
    let nonce_b64 = URL_SAFE_NO_PAD.encode(nonce_bytes);

    let key = derive_key(passphrase, &salt, m_cost_kib, t_cost, p_cost)
        .map_err(|e| AegisError::general(format!("Argon2id key derivation failed: {e}")))?;
    let aad = build_aad(VAULT_VERSION, scope, m_cost_kib, t_cost, p_cost, &salt_b64);

    let cipher = XChaCha20Poly1305::new(key.as_ref().into());
    let ciphertext = cipher
        .encrypt(
            XNonce::from_slice(&nonce_bytes),
            Payload {
                msg: plaintext,
                aad: aad.as_bytes(),
            },
        )
        .map_err(|_| AegisError::general("AEAD encryption failed"))?;

    Ok(VaultEnvelope {
        format: VAULT_FORMAT.to_string(),
        version: VAULT_VERSION,
        kdf: KdfParams {
            algorithm: KDF_ALGORITHM.to_string(),
            m_cost_kib,
            t_cost,
            p_cost,
            salt_b64,
        },
        cipher: CipherParams {
            algorithm: CIPHER_ALGORITHM.to_string(),
            nonce_b64,
        },
        ciphertext_b64: URL_SAFE_NO_PAD.encode(ciphertext),
    })
}

/// Decrypt a `VaultEnvelope` and verify its AAD binding against `scope`.
pub fn decrypt_vault(
    scope: &str,
    passphrase: &str,
    env: &VaultEnvelope,
) -> Result<Zeroizing<Vec<u8>>> {
    let auth_err = || {
        AegisError::auth(format!(
            "failed to unlock scope \"{scope}\": wrong passphrase or corrupted vault"
        ))
    };

    if env.format != VAULT_FORMAT || env.version != VAULT_VERSION {
        return Err(auth_err());
    }
    if env.kdf.algorithm != KDF_ALGORITHM || env.cipher.algorithm != CIPHER_ALGORITHM {
        return Err(auth_err());
    }
    if !(MIN_M_COST_KIB..=MAX_M_COST_KIB).contains(&env.kdf.m_cost_kib)
        || !(MIN_T_COST..=MAX_T_COST).contains(&env.kdf.t_cost)
        || !(MIN_P_COST..=MAX_P_COST).contains(&env.kdf.p_cost)
    {
        return Err(auth_err());
    }

    let salt = URL_SAFE_NO_PAD
        .decode(&env.kdf.salt_b64)
        .map_err(|_| auth_err())?;
    if salt.len() != KDF_SALT_LEN {
        return Err(auth_err());
    }

    let nonce_bytes = URL_SAFE_NO_PAD
        .decode(&env.cipher.nonce_b64)
        .map_err(|_| auth_err())?;
    if nonce_bytes.len() != NONCE_LEN {
        return Err(auth_err());
    }

    let ciphertext = URL_SAFE_NO_PAD
        .decode(&env.ciphertext_b64)
        .map_err(|_| auth_err())?;

    let key = derive_key(
        passphrase,
        &salt,
        env.kdf.m_cost_kib,
        env.kdf.t_cost,
        env.kdf.p_cost,
    )
    .map_err(|_| auth_err())?;

    let aad = build_aad(
        env.version,
        scope,
        env.kdf.m_cost_kib,
        env.kdf.t_cost,
        env.kdf.p_cost,
        &env.kdf.salt_b64,
    );

    let cipher = XChaCha20Poly1305::new(key.as_ref().into());
    let plaintext = cipher
        .decrypt(
            XNonce::from_slice(&nonce_bytes),
            Payload {
                msg: &ciphertext,
                aad: aad.as_bytes(),
            },
        )
        .map_err(|_| auth_err())?;

    Ok(Zeroizing::new(plaintext))
}

fn derive_key(
    passphrase: &str,
    salt: &[u8],
    m_cost_kib: u32,
    t_cost: u32,
    p_cost: u32,
) -> std::result::Result<Zeroizing<[u8; 32]>, argon2::Error> {
    let params = Params::new(m_cost_kib, t_cost, p_cost, Some(32))?;
    let argon2 = Argon2::new(Algorithm::Argon2id, Version::V0x13, params);
    let mut key = Zeroizing::new([0u8; 32]);
    argon2.hash_password_into(passphrase.as_bytes(), salt, key.as_mut())?;
    Ok(key)
}

fn build_aad(
    version: u32,
    scope: &str,
    m_cost_kib: u32,
    t_cost: u32,
    p_cost: u32,
    salt_b64: &str,
) -> String {
    format!(
        "{VAULT_FORMAT}:v{version}:{scope}:{KDF_ALGORITHM}:{m_cost_kib}:{t_cost}:{p_cost}:{salt_b64}:{CIPHER_ALGORITHM}"
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::error::ExitCode;

    #[test]
    fn roundtrip_and_aad_binding() {
        let secret = b"{\"hello\":\"vault\"}";
        let env = encrypt_vault_with_kdf("prod", "correct-horse", secret, 4096, 1, 1).unwrap();

        let pt = decrypt_vault("prod", "correct-horse", &env).unwrap();
        assert_eq!(pt.as_slice(), secret);

        // Wrong passphrase fails with Auth exit code.
        let err = decrypt_vault("prod", "wrong-pass", &env).unwrap_err();
        assert_eq!(err.code, ExitCode::Auth);

        // Renamed scope fails AAD verification.
        let err = decrypt_vault("staging", "correct-horse", &env).unwrap_err();
        assert_eq!(err.code, ExitCode::Auth);

        // Tampered KDF header fails AAD verification.
        let mut tampered = env.clone();
        tampered.kdf.t_cost = 2;
        assert_eq!(
            decrypt_vault("prod", "correct-horse", &tampered)
                .unwrap_err()
                .code,
            ExitCode::Auth
        );
    }

    #[test]
    fn kdf_dos_bounds_return_auth_error() {
        let env = encrypt_vault_with_kdf("prod", "pass", b"{}", 4096, 1, 1).unwrap();

        let mut huge_t = env.clone();
        huge_t.kdf.t_cost = u32::MAX;
        assert_eq!(
            decrypt_vault("prod", "pass", &huge_t).unwrap_err().code,
            ExitCode::Auth
        );

        let mut huge_p = env.clone();
        huge_p.kdf.p_cost = 1000;
        assert_eq!(
            decrypt_vault("prod", "pass", &huge_p).unwrap_err().code,
            ExitCode::Auth
        );

        // Memory cost below MIN_M_COST_KIB and zero p_cost are rejected immediately with Auth.
        let mut tiny_m = env.clone();
        tiny_m.kdf.m_cost_kib = 512;
        assert_eq!(
            decrypt_vault("prod", "pass", &tiny_m).unwrap_err().code,
            ExitCode::Auth
        );

        let mut zero_p = env.clone();
        zero_p.kdf.p_cost = 0;
        assert_eq!(
            decrypt_vault("prod", "pass", &zero_p).unwrap_err().code,
            ExitCode::Auth
        );
    }
}
