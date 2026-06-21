/**
 * ed25519 publisher signature helpers.
 *
 * Used by:
 *   - packages/cli/src/index.ts  (`web3-webmcp sign|verify`)
 *   - packages/sdk/src/emitter/index.ts (manifest signature placeholder)
 *
 * Single source of truth. Pure functions, no I/O except DNS-TXT lookup in `verify`.
 * < 200 LOC. ed25519 via Node's built-in crypto (no extra dep).
 */

import { createHash, generateKeyPairSync, sign as nodeSign, verify as nodeVerify, createPrivateKey, createPublicKey } from 'node:crypto';
import { resolveTxt } from 'node:dns/promises';

export interface Ed25519Keypair {
  publicKeyHex: string;   // 32-byte raw public key, hex
  privateKeyPem: string;  // PEM PKCS8 (used to sign without re-deriving)
}

/** Generate a fresh ed25519 keypair. */
export function generateKeypair(): Ed25519Keypair {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  // Extract raw 32-byte public key from DER: last 32 bytes of SubjectPublicKeyInfo.
  const pubDer = publicKey.export({ type: 'spki', format: 'der' });
  const rawPub = pubDer.subarray(pubDer.length - 32);
  return {
    publicKeyHex: rawPub.toString('hex'),
    privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string,
  };
}

/** Canonicalize manifest by stripping any `signature` field then JSON-stringifying with sorted keys. */
export function canonicalManifest(manifest: Record<string, unknown>): string {
  const { signature: _drop, ...rest } = manifest;
  void _drop;
  return JSON.stringify(rest, Object.keys(rest).sort());
}

/** Sign manifest. Returns hex-encoded ed25519 signature over SHA-256(canonicalManifest). */
export function signManifest(manifest: Record<string, unknown>, privateKeyPem: string): string {
  const digest = createHash('sha256').update(canonicalManifest(manifest)).digest();
  const key = createPrivateKey(privateKeyPem);
  const sig = nodeSign(null, digest, key);
  return sig.toString('hex');
}

/** Verify manifest signature against a 32-byte raw ed25519 public key (hex). */
export function verifyManifest(
  manifest: Record<string, unknown>,
  signatureHex: string,
  publicKeyHex: string,
): boolean {
  const digest = createHash('sha256').update(canonicalManifest(manifest)).digest();
  const pubKey = createPublicKey({
    key: rawEd25519ToSpki(Buffer.from(publicKeyHex, 'hex')),
    format: 'der',
    type: 'spki',
  });
  return nodeVerify(null, digest, pubKey, Buffer.from(signatureHex, 'hex'));
}

/** Build the DNS-TXT record string per the WebMCP F1 spec. */
export function formatDnsTxt(domain: string, publicKeyHex: string): string {
  return `_webmcp.${domain} TXT "v=webmcp1; pubkey=${publicKeyHex}"`;
}

/** Parse a DNS-TXT record value back to its pubkey. Tolerant of quotes + whitespace. */
export function parseDnsTxtPubkey(txtValue: string): string | null {
  const m = /(?:^|;|\s)pubkey=([0-9a-f]{64})\b/i.exec(txtValue);
  return m ? m[1]!.toLowerCase() : null;
}

/** Resolve `_webmcp.<domain>` and return the first valid pubkey found, or null. */
export async function resolveWebMCPPubkey(domain: string): Promise<string | null> {
  try {
    const records = await resolveTxt(`_webmcp.${domain}`);
    for (const chunks of records) {
      const value = chunks.join('');
      const pk = parseDnsTxtPubkey(value);
      if (pk) return pk;
    }
    return null;
  } catch {
    return null;
  }
}

// --- internal: wrap raw 32-byte ed25519 pubkey into SPKI DER ---
// SPKI prefix: SEQUENCE(LEN=46) {SEQUENCE(LEN=5){OID 1.3.101.112}, BIT STRING(LEN=33){0x00 || pubkey}}
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');
function rawEd25519ToSpki(raw32: Buffer): Buffer {
  if (raw32.length !== 32) throw new Error('ed25519 pubkey must be 32 bytes');
  return Buffer.concat([ED25519_SPKI_PREFIX, raw32]);
}
