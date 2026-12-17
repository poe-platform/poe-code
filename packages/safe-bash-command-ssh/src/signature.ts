import { decodeBase64, encodeBase64 } from "safe-bash-byte-codec-engine";
import { PublicDiagnostic } from "safe-bash-contracts/diagnostics";
import { concat, field, parseKey, publicKeys, Reader, text, uint, type PublicKey } from "./key-material.js";
import { parseKrl, revoked } from "./key-revocation.js";

export function decodeSignature(armor: string): { key: PublicKey; tail: Uint8Array } {
  const lines = armor.trim().split("\n").map(line => line.trim());
  if (lines.shift() !== "-----BEGIN SSH SIGNATURE-----" || lines.pop() !== "-----END SSH SIGNATURE-----") throw new PublicDiagnostic("invalid SSHSIG armor");
  const data = decodeBase64(lines.join("")), reader = new Reader(data);
  if (text(reader.take(6)) !== "SSHSIG" || reader.number() !== 1) throw new PublicDiagnostic("invalid SSHSIG header");
  const key = parseKey(reader.field());
  return { key, tail: data.subarray(reader.offset) };
}

export function encodeSignature(key: Uint8Array, tail: Uint8Array): string {
  const bytes = concat(new TextEncoder().encode("SSHSIG"), uint(1), field(key), tail);
  return `-----BEGIN SSH SIGNATURE-----\n${encodeBase64(bytes, 70)}\n-----END SSH SIGNATURE-----\n`;
}

export function isRevoked(bytes: Uint8Array, key: PublicKey): boolean {
  if (text(bytes.subarray(0, 8)) === "SSHKRL\n\0") return revoked(parseKrl(bytes), key);
  for (const line of text(bytes).split("\n")) {
    if (!line.trim() || line.trimStart().startsWith("#")) continue;
    const revokedKey = publicKeys(line).next().value;
    if (!revokedKey) throw new PublicDiagnostic("invalid revocation list");
    if ([key.plain, key.cert?.ca.plain].some(blob => blob !== undefined && blob.length === revokedKey.plain.length && blob.every((byte, i) => byte === revokedKey.plain[i]))) return true;
  }
  return false;
}
