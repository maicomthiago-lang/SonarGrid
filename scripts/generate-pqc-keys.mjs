#!/usr/bin/env node
/**
 * Generate Post-Quantum Cryptography (PQC) & symmetric keys for SonarGrid.
 *
 * Usage:
 *   npm install --no-save @noble/post-quantum   # optional for real ML-DSA-65 (FIPS 204)
 *   node scripts/generate-pqc-keys.mjs
 *
 * Outputs hex-encoded keys to stdout for copying into .env / Vercel Environment Variables.
 */

import { randomBytes } from "node:crypto";

const toHex = (buf) => Buffer.from(buf).toString("hex");

async function main() {
  const secretKey = toHex(randomBytes(64)); // 512 bits for HS512 JWT/session signing
  const aes256Key = toHex(randomBytes(32)); // 256 bits for AES-256-GCM at rest

  console.log("# === SonarGrid Quantum-Resistant & PQC Keys ===");
  console.log("# Copy these values into .env or Vercel Environment Variables (never commit them!)\n");
  console.log(`SONARGRID_SECRET_KEY=${secretKey}`);
  console.log(`QUANTUM_MASTER_AES256_KEY=${aes256Key}`);

  try {
    const mldsaMod = await import("@noble/post-quantum/ml-dsa");
    const mlDsa65 = mldsaMod.ml_dsa65;
    if (!mlDsa65 || typeof mlDsa65.keygen !== "function") {
      throw new Error("ml_dsa65.keygen not found in @noble/post-quantum/ml-dsa");
    }
    const seed = randomBytes(32);
    const { publicKey, secretKey: pqcSecretKey } = mlDsa65.keygen(seed);
    console.log(`PQC_SIGNING_PUBLIC_KEY=${toHex(publicKey)}`);
    console.log(`PQC_SIGNING_SECRET_KEY=${toHex(pqcSecretKey)}`);
    console.log("\n# ML-DSA-65 (NIST FIPS 204) keypair generated successfully.");
  } catch (err) {
    console.log("\n# [INFO] @noble/post-quantum not installed — ML-DSA-65 keypair skipped.");
    console.log("# Install it and re-run to generate FIPS 204 keys:");
    console.log("#   npm install --no-save @noble/post-quantum && node scripts/generate-pqc-keys.mjs");
  }
}

main().catch((err) => {
  console.error("Failed to generate PQC keys:", err);
  process.exit(1);
});
