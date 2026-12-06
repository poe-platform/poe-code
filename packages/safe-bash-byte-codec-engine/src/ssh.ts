import {decodeBase64, encodeBase64} from "./index.js";
import {byteCodecRuntime} from "./runtime.js";

function transform(input: readonly Uint8Array[], operation: number, check = 0): Uint8Array | undefined {
  const wasm = byteCodecRuntime();
  const length = input.reduce((sum, bytes) => sum + bytes.length, 0);
  const buffer = wasm.ssh_key_create(length);
  try {
    const target = new Uint8Array(wasm.memory.buffer, wasm.ssh_key_data(buffer), length);
    let offset = 0;
    for (const bytes of input) { target.set(bytes, offset); offset += bytes.length; }
    if (!wasm.ssh_key_transform(buffer, operation, check)) return undefined;
    return new Uint8Array(new Uint8Array(wasm.memory.buffer, wasm.ssh_key_data(buffer), wasm.ssh_key_length(buffer)));
  } finally { wasm.ssh_key_destroy(buffer); }
}

export function sshEd25519PubkeyBlob(pubKey: Uint8Array): Uint8Array {
  if (pubKey.length !== 32) throw new RangeError("Ed25519 public key must contain 32 bytes");
  return transform([pubKey], 0)!;
}

export function formatOpenSshEd25519PrivateKey(seed: Uint8Array, pubKey: Uint8Array, comment: string, check: number): string {
  if (seed.length !== 32 || pubKey.length !== 32) throw new RangeError("Ed25519 keys must contain 32 bytes");
  const raw = transform([seed, pubKey, new TextEncoder().encode(comment)], 2, check)!;
  try {
    return `-----BEGIN OPENSSH PRIVATE KEY-----\n${encodeBase64(raw, 70)}\n-----END OPENSSH PRIVATE KEY-----\n`;
  } finally { raw.fill(0); }
}

export function parseOpenSshEd25519PrivateKey(pem: string): {seed: Uint8Array; pubKey: Uint8Array; comment: string} | undefined {
  const b64 = pem.split("\n").map(line => line.trim()).filter(line => !line.startsWith("-----") && line.length > 0).join("");
  const raw = decodeBase64(b64);
  try {
    const key = transform([raw], 3);
    if (!key) return undefined;
    try {
      return {seed: key.slice(0, 32), pubKey: key.slice(32, 64), comment: new TextDecoder().decode(key.subarray(64))};
    } finally { key.fill(0); }
  } finally { raw.fill(0); }
}

export function parseOpenSshEd25519PublicKey(line: string): {pubKey: Uint8Array; comment: string} | undefined {
  const parts = line.trim().split(/\s+/);
  const found = parts.indexOf("ssh-ed25519");
  const index = found < 0 ? 0 : found;
  const b64 = parts[index + 1];
  if (!b64) return undefined;
  const pubKey = transform([decodeBase64(b64)], 1);
  return pubKey ? {pubKey, comment: parts.slice(index + 2).join(" ")} : undefined;
}
