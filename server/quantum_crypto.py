"""
Post-Quantum & Quantum-Resistant Cryptography helpers for SonarGrid (Python Backend).

- AES-256-GCM authenticated encryption at rest (`encrypt_quantum_safe` / `decrypt_quantum_safe`)
  using a 256-bit key from QUANTUM_MASTER_AES256_KEY (64 hex characters).
- Quantum-resistant hashing (`quantum_hash_sha384`, `quantum_hash_sha512`, `quantum_hmac_sha512`)
  providing 192-bit / 256-bit collision resistance margins against Grover's algorithm.
- ML-DSA-65 (NIST FIPS 204) signature interface (`sign_post_quantum` / `verify_post_quantum`)
  backed by a real ML-DSA-65 provider (`oqs` / `pqcrypto` / `dilithium_py`) when installed.
"""

import base64
import hashlib
import hmac
import os
import secrets
from typing import Optional

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

AES256_PREFIX = "pqc:aes256gcm:v1:"


def _get_aes256_key() -> bytes:
    raw = (os.environ.get("QUANTUM_MASTER_AES256_KEY") or "").strip()
    if not raw:
        raise RuntimeError(
            "QUANTUM_MASTER_AES256_KEY não está configurada. "
            "Gere uma chave de 256 bits com: node scripts/generate-pqc-keys.mjs"
        )
    try:
        key = bytes.fromhex(raw)
    except ValueError as exc:
        raise RuntimeError("QUANTUM_MASTER_AES256_KEY deve estar em formato hexadecimal (64 chars).") from exc
    if len(key) != 32:
        raise RuntimeError(f"QUANTUM_MASTER_AES256_KEY deve ter exatamente 32 bytes (256 bits), recebido {len(key)}.")
    return key


def encrypt_quantum_safe(plaintext: str, aad: Optional[bytes] = None) -> str:
    """Encrypt sensitive tenant fields at rest using AES-256-GCM with a random 96-bit nonce."""
    if plaintext is None:
        return ""
    if str(plaintext).startswith(AES256_PREFIX):
        return str(plaintext)
    key = _get_aes256_key()
    nonce = secrets.token_bytes(12)
    ct = AESGCM(key).encrypt(nonce, str(plaintext).encode("utf-8"), aad)
    return (
        f"{AES256_PREFIX}"
        f"{base64.urlsafe_b64encode(nonce).decode('ascii').rstrip('=')}:"
        f"{base64.urlsafe_b64encode(ct).decode('ascii').rstrip('=')}"
    )


def decrypt_quantum_safe(ciphertext: str, aad: Optional[bytes] = None) -> str:
    """Decrypt values created by encrypt_quantum_safe. Plaintext legacy values pass through safely."""
    if not ciphertext:
        return ""
    if not ciphertext.startswith(AES256_PREFIX):
        return ciphertext
    body = ciphertext[len(AES256_PREFIX) :]
    nonce_b64, ct_b64 = body.split(":", 1)
    nonce = base64.urlsafe_b64decode(nonce_b64 + "=" * (-len(nonce_b64) % 4))
    ct = base64.urlsafe_b64decode(ct_b64 + "=" * (-len(ct_b64) % 4))
    key = _get_aes256_key()
    pt = AESGCM(key).decrypt(nonce, ct, aad)
    return pt.decode("utf-8")


def quantum_hash_sha384(data: str) -> str:
    """Return hex-encoded SHA-384 digest (192-bit quantum collision margin)."""
    return hashlib.sha384(data.encode("utf-8")).hexdigest()


def quantum_hash_sha512(data: str) -> str:
    """Return hex-encoded SHA-512 digest (256-bit quantum collision margin)."""
    return hashlib.sha512(data.encode("utf-8")).hexdigest()


def quantum_hmac_sha512(secret: bytes, payload: bytes) -> bytes:
    """Return HMAC-SHA512 digest (HS512). Expands short secrets via SHA-512 for >=64-byte strength."""
    key = secret if len(secret) >= 64 else hashlib.sha512(secret).digest()
    return hmac.new(key, payload, hashlib.sha512).digest()


def _load_mldsa65_backend():
    """Locate an installed real NIST FIPS 204 ML-DSA-65 provider."""
    try:
        import oqs  # type: ignore

        return ("oqs", oqs)
    except Exception:
        pass
    try:
        from dilithium_py.ml_dsa import ML_DSA_65  # type: ignore

        return ("dilithium_py", ML_DSA_65)
    except Exception:
        pass
    return (None, None)


def sign_post_quantum(message: bytes, secret_key_hex: Optional[str] = None) -> str:
    """
    Sign a message using ML-DSA-65 (NIST FIPS 204) and return hex-encoded signature.
    Requires a real ML-DSA-65 provider (liboqs-python or dilithium-py) to avoid fake PQC.
    """
    sk_hex = (secret_key_hex or os.environ.get("PQC_SIGNING_SECRET_KEY") or "").strip()
    if not sk_hex:
        raise RuntimeError("PQC_SIGNING_SECRET_KEY não está configurada.")
    sk = bytes.fromhex(sk_hex)
    kind, mod = _load_mldsa65_backend()
    if kind == "oqs":
        with mod.Signature("ML-DSA-65", secret_key=sk) as signer:
            return signer.sign(message).hex()
    if kind == "dilithium_py":
        return mod.sign(sk, message).hex()
    raise RuntimeError(
        "Nenhum provedor ML-DSA-65 instalado no runtime Python. "
        "Instale `dilithium-py` ou `liboqs-python` para assinaturas FIPS 204 em Python, "
        "ou use `scripts/generate-pqc-keys.mjs` com `@noble/post-quantum`."
    )


def verify_post_quantum(message: bytes, signature_hex: str, public_key_hex: Optional[str] = None) -> bool:
    """Verify an ML-DSA-65 (NIST FIPS 204) signature."""
    pk_hex = (public_key_hex or os.environ.get("PQC_SIGNING_PUBLIC_KEY") or "").strip()
    if not pk_hex or not signature_hex:
        return False
    pk = bytes.fromhex(pk_hex)
    sig = bytes.fromhex(signature_hex)
    kind, mod = _load_mldsa65_backend()
    if kind == "oqs":
        with mod.Signature("ML-DSA-65") as verifier:
            return bool(verifier.verify(message, sig, pk))
    if kind == "dilithium_py":
        return bool(mod.verify(pk, message, sig))
    raise RuntimeError(
        "Nenhum provedor ML-DSA-65 instalado no runtime Python para verificar assinaturas FIPS 204."
    )
