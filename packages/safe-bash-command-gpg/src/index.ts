import { resolveFuseParent, resolveFusePath, type FuseRevision } from "safe-bash-contracts/filesystem";
import { statFusePath, readFuseFile, mkdirFusePath, writeFuseFile } from "safe-bash-contracts/filesystem";
import { deriveEd25519PublicKey, verifyEd25519 } from "safe-bash-checksum-engine/ed25519";
import { RustAes } from "safe-bash-checksum-engine/aes";
import { RustHash } from "safe-bash-checksum-engine/hash";
import { decodeBase64 as base64ToBytes, encodeBase64 as bytesToBase64 } from "safe-bash-byte-codec-engine";
import {
  FsError,
  commandRuntimeIdentity,
  getCommandArguments,
  readBytes,
  toByteSource,
  writeText,
  type ByteSource,
  type CommandContext,
  type CommandDefinition,
  type CommandResult,
  type VirtualShellPlugin,
} from "safe-bash-contracts";
import {canonicalText, cleartextMessage, cleartextPayload, readCleartext} from "./signed-text.js";
import { attachSignature, readSignedMessage, addEncryptionKey, certify, concat, decryptMessage, encryptMessage, importSecretKey, mergeCertificates, readCertificates, readSignatures, sign, signatureInfo, verifyMessage } from "./openpgp.js";
import { creationUmask } from "safe-bash-contracts/runtime-control";
import { PublicDiagnostic } from "safe-bash-contracts/diagnostics";
import { writeFileOutput } from "safe-bash-contracts/filesystem-output-budget";
import { drainCooperativeSteps, yieldTurn } from "safe-bash-contracts/yield";
import { printDigests } from "./digests.js";

export interface GpgLimits {
  readonly maxBufferedBytes: number;
}

export interface GpgCommandsOptions {
  readonly replace?: boolean;
  readonly limits?: Partial<GpgLimits>;
  readonly maxBufferedBytes?: number;
}

export type GpgOptions = GpgCommandsOptions;

export function settings(options: GpgCommandsOptions = {}): GpgLimits {
  const limits: GpgLimits = {
    maxBufferedBytes: options.limits?.maxBufferedBytes ?? options.maxBufferedBytes ?? Infinity,
  };
  for (const [name, value] of Object.entries(limits)) {
    if (value !== Infinity && (!Number.isSafeInteger(value) || value < 1)) {
      throw new RangeError(`Invalid gpg limit: ${name}`);
    }
  }
  return Object.freeze(limits);
}

const pathPosix = {
  resolve(cwd: string, target: string): string {
    const raw = target.startsWith("/") ? target : cwd.endsWith("/") ? cwd + target : `${cwd}/${target}`;
    const parts = raw.split("/");
    const stack: string[] = [];
    for (const part of parts) {
      if (!part || part === ".") continue;
      if (part === "..") stack.pop();
      else stack.push(part);
    }
    return `/${stack.join("/")}`;
  },
};

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.byteLength; i++) {
    out += bytes[i]!.toString(16).padStart(2, "0");
  }
  return out;
}

function pgpCrc24(data: Uint8Array): string {
  let crc = 0xb704ce;
  for (let i = 0; i < data.byteLength; i++) {
    crc ^= data[i]! << 16;
    for (let j = 0; j < 8; j++) {
      crc <<= 1;
      if ((crc & 0x1000000) !== 0) crc ^= 0x1864cfb;
    }
  }
  const b = new Uint8Array([(crc >>> 16) & 0xff, (crc >>> 8) & 0xff, crc & 0xff]);
  return `=${bytesToBase64(b)}`;
}

function fromHex(hex: string) {
  if (!/^(?:[a-f0-9]{2})+$/iu.test(hex)) throw new PublicDiagnostic("invalid keyring");
  return Uint8Array.from(hex.match(/../gu)!, b => Number.parseInt(b, 16));
}

function privateSeed(k: StoredGpgKey) {
  if (!k.seedHex) throw new PublicDiagnostic("No secret key");
  const seed = fromHex(k.seedHex);
  try {
    if (bytesToHex(deriveEd25519PublicKey(seed)) !== k.pubHex.toLowerCase()) throw new PublicDiagnostic("secret key does not match public key");
    return seed;
  } catch (error) { seed.fill(0); throw error; }
}

async function certificate(k: StoredGpgKey) {
  let bytes: Uint8Array;
  if (k.certHex) bytes = fromHex(k.certHex);
  else {
    const seed = privateSeed(k);
    try { bytes = (await certify(k.uid, fromHex(k.pubHex), seed, 0x60000000)).bytes; }
    finally { seed.fill(0); }
  }
  const certs = await readCertificates(bytes);
  const cert = certs[0]!;
  if (certs.length !== 1 || cert.uid !== k.uid || bytesToHex(cert.publicKey) !== k.pubHex) throw new PublicDiagnostic("certificate does not match keyring");
  return cert;
}

function armorPacket(label: string, bytes: Uint8Array) {
  return `-----BEGIN PGP ${label}-----\n\n${bytesToBase64(bytes, 64)}\n${pgpCrc24(bytes)}\n-----END PGP ${label}-----\n`;
}

async function verifyOpenPgpDetachedSignature(
  signature: Uint8Array,
  payload: Uint8Array,
  keys: readonly StoredGpgKey[],
  textOnly = false,
): Promise<{ valid: boolean; signerUid: string; keyIdHex: string; validSig?: string; expired?: number; revoked?: boolean; algorithm?: number; missingKey?: boolean; errorSig?: string | undefined }> {
  const pkt = signature[0]! & 128 ? signature : base64ToBytes(textDecoder.decode(signature)
    .split("\n").map(l => l.trim()).filter(l => !l.startsWith("-----") && !l.startsWith("=") && !l.includes(":")).join(""));
  const info = signatureInfo(pkt);
  const keyId = info ? bytesToHex(info.keyId).toUpperCase() : "";
  const issuerFingerprint = info ? bytesToHex(info.fingerprint).toUpperCase() : "";
  const failure = {valid: false, signerUid: "", keyIdHex: keyId, missingKey: Boolean(info),
    errorSig: info ? `${keyId} ${info.algorithm} ${info.hashAlgorithm} ${info.kind.toString(16).padStart(2, "0")} ${info.time} 9${issuerFingerprint ? ` ${issuerFingerprint}` : ""}` : undefined};
  for (const k of keys) {
    if (!k.certHex && !k.seedHex) {
      if (k.keyIdHex === keyId) { failure.missingKey = false; failure.signerUid = k.uid; }
      continue;
    }
    const cert = await certificate(k);
    for (const signer of cert.signers) {
      const signerFingerprint = bytesToHex(signer.fp).toUpperCase();
      if (issuerFingerprint ? signerFingerprint === issuerFingerprint : signerFingerprint.endsWith(keyId) && keyId !== "") {
        failure.missingKey = false;
        failure.signerUid = k.uid;
      }
      const signed = await verifyMessage(pkt, signer.fp, signer.publicKey, payload);
      if (signed && (!textOnly || signed.kind === 1) && signed.time >= signer.created) {
        const time = signed.time;
        const fp = bytesToHex(signer.fp).toUpperCase(), primary = bytesToHex(cert.fp).toUpperCase();
        const date = new Date(time * 1000).toISOString().slice(0, 10);
        const expires = Math.min(cert.expires ?? Infinity, signer.expires ?? Infinity);
        const algorithm = signer.publicKey.length === 32 ? 22 : signer.publicKey[5]!;
        return { valid: true, signerUid: k.uid, keyIdHex: fp.slice(-16),
          revoked: cert.revoked || signer.revoked, algorithm,
          ...(expires <= Date.now() / 1000 ? { expired: expires } : {}),
          validSig: `${fp} ${date} ${time} 0 4 0 ${algorithm} ${signed.hashAlgorithm} ${signed.kind.toString(16).padStart(2, "0")} ${primary}` };
      }
    }
  }
  if (textOnly || pkt.byteLength < 10 || pkt[0] !== 0xc2) {
    return failure;
  }
  let idx = 1;
  if (pkt[1]! < 192) idx = 2;
  else if (pkt[1] === 0xff) idx = 6;
  const body = pkt.slice(idx);
  if (body.byteLength < 6 || body[0] !== 4) {
    return failure;
  }
  const hashedLen = (body[4]! << 8) | body[5]!;
  const sigHeaderEnd = 6 + hashedLen;
  const sigHeader = body.slice(0, sigHeaderEnd);

  let keyIdHex = "0000000000000000";
  let signerUid = "unknown";
  let sp = 6;
  while (sp < sigHeaderEnd) {
    const slen = body[sp]!;
    if (sp + 1 + slen > sigHeaderEnd || slen === 0) break;
    const stype = body[sp + 1]!;
    const sdata = body.slice(sp + 2, sp + 1 + slen);
    if (stype === 16 && sdata.byteLength === 8) keyIdHex = bytesToHex(sdata).toUpperCase();
    else if (stype === 28) signerUid = textDecoder.decode(sdata);
    sp += 1 + slen;
  }

  const unhashedLen = (body[sigHeaderEnd]! << 8) | body[sigHeaderEnd + 1]!;
  const unhashedEnd = sigHeaderEnd + 2 + unhashedLen;
  let pubKey: Uint8Array | undefined;
  let usp = sigHeaderEnd + 2;
  while (usp < unhashedEnd) {
    const slen = body[usp]!;
    if (usp + 1 + slen > unhashedEnd || slen === 0) break;
    const stype = body[usp + 1]!;
    const sdata = body.slice(usp + 2, usp + 1 + slen);
    if (stype === (0x80 | 28) && sdata.byteLength === 32) pubKey = sdata;
    usp += 1 + slen;
  }
  if (!pubKey || unhashedEnd + 2 + 68 > body.byteLength) {
    return failure;
  }
  const fingerprint = new RustHash("sha256").update(pubKey).digest();
  const derivedKeyId = bytesToHex(fingerprint.slice(24, 32)).toUpperCase();
  const trustedKey = keys.find(key => !key.certHex && key.keyIdHex === derivedKeyId && key.pubHex.toLowerCase() === bytesToHex(pubKey));
  if (keyIdHex !== derivedKeyId || !trustedKey) {
    return failure;
  }
  signerUid = trustedKey.uid;
  const mpiStart = unhashedEnd + 2;
  const sigBytes = new Uint8Array(64);
  sigBytes.set(body.slice(mpiStart + 2, mpiStart + 34), 0);
  sigBytes.set(body.slice(mpiStart + 36, mpiStart + 68), 32);

  const hLen = sigHeader.byteLength;
  const hash = new RustHash("sha256");
  try {
    const digest = hash.update(payload).update(sigHeader).update(new Uint8Array(
      [4, 0xff, (hLen >>> 24) & 0xff, (hLen >>> 16) & 0xff, (hLen >>> 8) & 0xff, hLen & 0xff],
    )).digest();
    const valid = verifyEd25519(sigBytes, digest, pubKey);
    return { valid, signerUid, keyIdHex };
  } finally { hash.destroy(); }
}

const SYM_MAGIC = new Uint8Array([0x50, 0x47, 0x50, 0x53, 0x59, 0x4d, 0x31, 0x00]); // "PGPSYM1\0"

async function deriveSymmetricKey(passphrase: string, salt: Uint8Array, signal: AbortSignal): Promise<RustAes> {
  const password = textEncoder.encode(passphrase);
  let key: Uint8Array | undefined;
  try {
    key = await RustHash.pbkdf2Async("sha256", password, salt, 10000, 32, signal);
    return new RustAes(key);
  } finally { password.fill(0); key?.fill(0); }
}

async function encryptSymmetric(plaintext: Uint8Array, passphrase: string, armor: boolean, signal: AbortSignal): Promise<Uint8Array> {
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveSymmetricKey(passphrase, salt, signal);
  let cipherBuf: Uint8Array;
  try { cipherBuf = await drainCooperativeSteps(key.encryptGcm(plaintext, iv, signal), signal); }
  finally { key.destroy(); }
  const envelope = new Uint8Array(SYM_MAGIC.byteLength + salt.byteLength + iv.byteLength + cipherBuf.byteLength);
  envelope.set(SYM_MAGIC, 0);
  envelope.set(salt, SYM_MAGIC.byteLength);
  envelope.set(iv, SYM_MAGIC.byteLength + salt.byteLength);
  envelope.set(cipherBuf, SYM_MAGIC.byteLength + salt.byteLength + iv.byteLength);
  if (!armor) return envelope;
  const b64 = bytesToBase64(envelope, 64);
  return textEncoder.encode(`-----BEGIN PGP MESSAGE-----\n\n${b64}\n-----END PGP MESSAGE-----\n`);
}

async function decryptSymmetric(input: Uint8Array, passphrase: string, signal: AbortSignal): Promise<Uint8Array> {
  let envelope = input;
  const head = textDecoder.decode(input.subarray(0, Math.min(64, input.byteLength)));
  if (head.includes("-----BEGIN PGP MESSAGE-----")) {
    const b64 = textDecoder
      .decode(input)
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(line => line.length > 0 && !line.startsWith("-----") && !line.startsWith("="))
      .join("");
    envelope = base64ToBytes(b64);
  }
  const minLen = SYM_MAGIC.byteLength + 16 + 12 + 16;
  if (envelope.byteLength < minLen) {
    throw new Error("decryption failed: Bad session key");
  }
  for (let i = 0; i < SYM_MAGIC.byteLength; i++) {
    if (envelope[i] !== SYM_MAGIC[i]) {
      throw new Error("decryption failed: Bad session key");
    }
  }
  const salt = envelope.subarray(SYM_MAGIC.byteLength, SYM_MAGIC.byteLength + 16);
  const iv = envelope.subarray(SYM_MAGIC.byteLength + 16, SYM_MAGIC.byteLength + 28);
  const cipher = envelope.subarray(SYM_MAGIC.byteLength + 28);
  const key = await deriveSymmetricKey(passphrase, salt, signal);
  try {
    return await drainCooperativeSteps(key.decryptGcm(cipher, iv, signal), signal);
  } catch {
    signal.throwIfAborted();
    throw new Error("decryption failed: Bad session key");
  } finally { key.destroy(); }
}

interface StoredGpgKey {
  uid: string;
  keyIdHex: string;
  seedHex?: string;
  signingSecrets?: Record<string, string>;
  encryptionSecretHex?: string;
  certHex?: string;
  pubHex: string;
}

async function loadKeyring(context: CommandContext, keyringPath: string): Promise<StoredGpgKey[]> {
  const { fs, signal } = context;
  try {
    if ((await statFusePath(fs, keyringPath, {...({signal}), followFinal: false})).type !== "file") throw new PublicDiagnostic("keyring is not a regular file");
  } catch (error) {
    if (error instanceof FsError && error.code === "ENOENT") return [];
    throw error;
  }
  const raw = await readFuseFile(fs, keyringPath, {signal});
  try {
    const keys = JSON.parse(textDecoder.decode(raw)) as StoredGpgKey[];
    if (Array.isArray(keys) && keys.every(key => typeof key?.uid === "string" && typeof key.keyIdHex === "string" && typeof key.pubHex === "string")) return keys;
  } catch { /* A parser diagnostic could quote private file contents. */ }
  throw new PublicDiagnostic("invalid keyring");
}

async function saveKeyring(context: CommandContext, keyringPath: string, keys: StoredGpgKey[], previous: readonly StoredGpgKey[]): Promise<void> {
  const { fs, signal } = context;
  const dir = pathPosix.resolve(keyringPath, "..");
  await mkdirFusePath(fs, dir, { recursive: true, mode: 0o700, signal });
  const target = await resolveFuseParent(fs, keyringPath, {signal});
  try {
    if (target.attr.permissions !== true || !fs.publish) throw new PublicDiagnostic("private keyring publication is unsupported");
    let expected: FuseRevision | null = null;
    try {
      const entry = await resolveFusePath(fs, "keyring.json", {root:target.ino, followFinal:false, signal});
      try {
        if (entry.attr.type !== "file" || !entry.attr.revision) throw new PublicDiagnostic("invalid keyring path");
        expected = entry.attr.revision;
      } finally { await entry.forget(); }
    } catch (error) {
      signal.throwIfAborted();
      if (!(error instanceof FsError && error.code === "ENOENT")) throw error;
    }
    if (JSON.stringify(await loadKeyring(context, keyringPath)) !== JSON.stringify(previous)) throw new PublicDiagnostic("keyring changed during update");
    const bytes = textEncoder.encode(JSON.stringify(keys, null, 2));
    await writeFileOutput(context, bytes, async data => {
      const entry = await fs.publish!(target.ino, target.name, toByteSource(data), {
        expected, mode:0o600, ancestors:target.ancestors, signal,
      });
      await fs.forget(entry.ino, 1);
    });
  } finally { await target.forget(); }
}

async function matchesSelectors(key: StoredGpgKey, queries: readonly string[], fingerprint?: string) {
  for (const value of queries) {
    const id = value.replace(/^0x/iu, "").replace(/!$/u, "").toUpperCase();
    if (/^(?:[A-F0-9]{8}|[A-F0-9]{16}|[A-F0-9]{40})$/u.test(id)) {
      if (key.certHex && (await certificate(key)).signers.some(s => bytesToHex(s.fp).toUpperCase().endsWith(id))) return true;
      if (id.length === 40) {
        if (!key.certHex && !key.seedHex) continue;
        fingerprint ??= bytesToHex((await certificate(key)).fp).toUpperCase();
        if (fingerprint === id) return true;
      } else if (key.keyIdHex.toUpperCase().endsWith(id)) return true;
    } else if (value) {
      const uids = key.certHex ? (await certificate(key)).uids : [key.uid];
      if (uids.some(uid => uid.toLowerCase().includes(value.toLowerCase()))) return true;
    }
  }
  return !queries.length;
}

async function generateKey(context: CommandContext, keyringPath: string, uid: string, encryption: boolean): Promise<StoredGpgKey> {
  const keys = await loadKeyring(context, keyringPath);
  const found = keys.find(k => k.uid === uid);
  if (found) {
    if (!found.seedHex || !/^[0-9a-f]{64}$/iu.test(found.seedHex)) throw new PublicDiagnostic("No secret key");
    return found;
  }
  const seed = crypto.getRandomValues(new Uint8Array(32));
  let secret: Uint8Array | undefined;
  try {
    const pub = deriveEd25519PublicKey(seed);
    const cert = await certify(uid, pub, seed, Math.floor(Date.now() / 1000));
    if (encryption) {
      secret = crypto.getRandomValues(new Uint8Array(32));
      cert.bytes = addEncryptionKey(cert.bytes, seed, secret, Math.floor(Date.now() / 1000));
    }
    const key = { uid, keyIdHex: bytesToHex(cert.fp.subarray(12)).toUpperCase(), seedHex: bytesToHex(seed),
      pubHex: bytesToHex(pub), certHex: bytesToHex(cert.bytes), ...(secret ? {encryptionSecretHex: bytesToHex(secret)} : {}) };
    await saveKeyring(context, keyringPath, [...keys, key], keys);
    return key;
  } finally { seed.fill(0); secret?.fill(0); }
}

async function collectSourceBytes(source: ByteSource, maxBytes: number, signal: AbortSignal): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  let quantum = 0;
  let chunksRead = 0;
  for await (const chunk of readBytes(source, signal)) {
    total += chunk.byteLength;
    signal.throwIfAborted();
    quantum += Math.max(1, chunk.byteLength);
    if (quantum >= 16384 || ++chunksRead >= 128) {
      quantum = 0;
      chunksRead = 0;
      await yieldTurn(signal);
    }
    if (total > maxBytes) {
      throw new PublicDiagnostic(`input exceeds maximum buffered size of ${maxBytes} bytes`);
    }
    if (chunk.byteLength > 0) chunks.push(chunk);
  }
  if (chunks.length === 0) return new Uint8Array(0);
  if (chunks.length === 1) return chunks[0]!;
  const result = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
}

async function readLimitedFile(context: CommandContext, path: string, maxBytes: number): Promise<Uint8Array> {
  try {
    const bytes = await readFuseFile(context.fs, path, { ...(maxBytes === Infinity ? {} : { maxBytes }), signal: context.signal });
    if (bytes.byteLength > maxBytes) {
      throw new PublicDiagnostic(`input exceeds maximum buffered size of ${maxBytes} bytes`);
    }
    return bytes;
  } catch (error) {
    if (error instanceof FsError && error.code === "EFBIG") {
      throw new PublicDiagnostic(`input exceeds maximum buffered size of ${maxBytes} bytes`);
    }
    throw error;
  }
}

export function createGpgCommand(options: GpgCommandsOptions = {}): CommandDefinition {
  const limits = settings(options);
  return {
    name: "gpg",
    description: "OpenPGP key management and digital signature tool",
    runtimeIdentity: commandRuntimeIdentity,
    async execute(context: CommandContext): Promise<CommandResult> {
      context.signal.throwIfAborted();
      const args = getCommandArguments(context).args;
      const maxBytes = Math.min(
        limits.maxBufferedBytes,
        (context as { limits?: { maxInputBytes?: number } }).limits?.maxInputBytes ?? limits.maxBufferedBytes,
      );

      let version = false;
      let printMd = false;
      let help = false;
      let detachSign = false;
      let inlineSign = false;
      let clearSign = false;
      let textMode = false;
      let verify = false;
      let batch = false;
      let listKeys = false;
      let listSecret = false;
      let quickGenKey = false;
      let exportKeys = false;
      let quiet = false;
      let importKeys = false;
      let symmetric = false;
      let encrypt = false;
      let decrypt = false;
      let armor = false;
      let overwrite = false;
      let withColons = false;
      let passphrase: string | undefined;
      let passphraseFile: string | undefined;
      let passphraseFd: string | undefined;
      let signerUid: string | undefined;
      let statusFd: string | undefined;
      let outFile: string | undefined;
      let homeDir: string | undefined;
      const positionals: string[] = [];
      const recipients: string[] = [];

      for (let i = 0; i < args.length; i++) {
        const a = args[i]!;
        if (a === "--") { positionals.push(...args.slice(i + 1)); break; }
        else if (a === "--version") version = true;
        else if (a === "--print-md") printMd = true;
        else if (a === "--help" || a === "-h") help = true;
        else if (a === "--detach-sign" || a === "-b" || a === "-bsa") { detachSign = true; if (a === "-bsa") armor = true; }
        else if (a === "-s" || a === "--sign") inlineSign = true;
        else if (a === "--clearsign" || a === "--clear-sign") clearSign = true;
        else if (a === "--textmode" || a === "-t") textMode = true;
        else if (a === "--no-textmode") textMode = false;
        else if (a === "--verify") verify = true;
        else if (a === "-c" || a === "--symmetric") symmetric = true;
        else if (a === "-e" || a === "--encrypt") encrypt = true;
        else if ((a === "-r" || a === "--recipient") && i + 1 < args.length) recipients.push(args[++i]!);
        else if (a.startsWith("--recipient=")) recipients.push(a.slice("--recipient=".length));
        else if (a.startsWith("-r") && a.length > 2) recipients.push(a.slice(2));
        else if (a === "-d" || a === "--decrypt") decrypt = true;
        else if (a === "-a" || a === "--armor") armor = true;
        else if (a === "--list-keys" || a === "-k" || a === "--list-secret-keys" || a === "-K") { listKeys = true; listSecret = a === "--list-secret-keys" || a === "-K"; }
        else if (a === "--quick-generate-key" || a === "--quick-gen-key")
          quickGenKey = true;
        else if (a === "--export") exportKeys = true;
        else if (a === "-q" || a === "--quiet") quiet = true;
        else if (a === "--import") importKeys = true;
        else if (a === "--homedir" && i + 1 < args.length) homeDir = args[++i];
        else if (a.startsWith("--homedir=")) homeDir = a.slice("--homedir=".length);
        else if (a === "--with-colons") withColons = true;
        else if ((a === "-u" || a === "--local-user" || a === "-bsau") && i + 1 < args.length) {
          if (a === "-bsau") { armor = true; detachSign = true; }
          signerUid = args[++i]!;
        }
        else if (a.startsWith("-bsau") && a.length > 5) {
          detachSign = true;
          armor = true;
          signerUid = a.slice(5);
        } else if (a === "--status-fd" && i + 1 < args.length) statusFd = args[++i];
        else if (a.startsWith("--status-fd=")) statusFd = a.slice("--status-fd=".length);
        else if (a === "--passphrase" && i + 1 < args.length) passphrase = args[++i];
        else if (a.startsWith("--passphrase=")) passphrase = a.slice("--passphrase=".length);
        else if (a === "--passphrase-file" && i + 1 < args.length) passphraseFile = args[++i];
        else if (a.startsWith("--passphrase-file=")) passphraseFile = a.slice("--passphrase-file=".length);
        else if (a === "--passphrase-fd" && i + 1 < args.length) passphraseFd = args[++i];
        else if (a.startsWith("--passphrase-fd=")) passphraseFd = a.slice("--passphrase-fd=".length);
        else if (a === "--pinentry-mode" || a.startsWith("--pinentry-mode=")) {
          const mode = a === "--pinentry-mode" ? args[++i] : a.slice("--pinentry-mode=".length);
          if (mode !== "loopback") {
            await writeText(context.stderr, "gpg: unsupported --pinentry-mode: only loopback is supported\n");
            return { exitCode: 2 };
          }
        }
        else if ((a === "-o" || a === "--output") && i + 1 < args.length) outFile = args[++i];
        else if (a.startsWith("--output=")) outFile = a.slice("--output=".length);
        else if (a === "--yes") overwrite = true;
        else if (a === "--batch" || a === "--no-batch") batch = a === "--batch";
        else if (a === "--no-tty" || a === "--no-options") continue;
        else if (a !== "-" && a.startsWith("-")) {
          await writeText(context.stderr, `gpg: unknown option: ${a}\n`);
          return { exitCode: 2 };
        }
        else positionals.push(a);
      }

      if (help) {
        await writeText(context.stdout, `Usage: gpg [options] [file]
Safe Bash OpenPGP profile; all files and keys use the virtual filesystem.

Commands:
  --quick-generate-key USER-ID [ed25519 [sign [never|0]]]
  --list-keys, --list-secret-keys List available keys
  --import, --export              Import or export public certificates
  --sign, --clearsign             Sign a message
  --detach-sign                   Create a detached signature
  --verify                        Verify a signed message or signature
  --encrypt --recipient USER-ID   Encrypt for one or more recipients
  --symmetric                     Encrypt using the PGPSYM1 envelope
  --decrypt                       Decrypt a supported message
  --print-md ALGORITHM [FILES]    Print digests without accessing a keyring

Options:
  --armor                         Write text armor
  --output FILE, --output=FILE    Write to FILE (use - for stdout)
  --yes                           Allow replacing an existing output file
  --local-user USER-ID            Select the signing key
  --passphrase TEXT               Supply a symmetric passphrase
  --passphrase-file FILE          Read the passphrase from a virtual file
  --passphrase-fd 0               Read the passphrase from stdin with a file
  --pinentry-mode loopback        Use supplied passphrases without a prompt
  --status-fd 1|2                 Write machine status to stdout or stderr
  --with-colons                   Write machine-readable key listings
  --no-options                    Do not load configuration (always enforced)
  --help, -h                      Show this help
  --version                       Show version information

PGPSYM1 uses fixed PBKDF2-SHA256 and AES-256-GCM parameters.
Cipher/S2K overrides and interactive pinentry are unsupported.
Identity trust is not computed; a good signature does not establish trust.
`);
        return { exitCode: 0 };
      }

      if (version) {
        await writeText(context.stdout, "gpg (GnuPG) 2.4.5 (safe-bash)\nlibgcrypt 1.11.0\n");
        return { exitCode: 0 };
      }

      const keyringPath = pathPosix.resolve(pathPosix.resolve(context.cwd,
        homeDir ?? (context.env.GNUPGHOME || `${context.env.HOME || "/home/user"}/.gnupg`)), "keyring.json");
      try {
        if (printMd) {
          if (quickGenKey || listKeys || importKeys || exportKeys || detachSign || inlineSign || clearSign || verify || encrypt || symmetric || decrypt) throw new PublicDiagnostic("conflicting commands");
          return await printDigests(context, positionals, withColons, maxBytes);
        }
        if ((clearSign && (detachSign || inlineSign)) || ((detachSign || inlineSign || clearSign) && (symmetric || decrypt || verify))) throw new PublicDiagnostic("conflicting commands");
        let usedStdin = false;
        const signedData = async (paths: string[]) => {
          const parts = [];
          let remaining = maxBytes;
          for (const path of paths.length ? paths : ["-"]) {
            if (path === "-" && usedStdin) continue;
            const data = path === "-" ? await collectSourceBytes(context.stdin, remaining, context.signal)
              : await readLimitedFile(context, pathPosix.resolve(context.cwd, path), remaining);
            usedStdin ||= path === "-";
            remaining -= data.byteLength;
            parts.push(data);
          }
          return parts.length === 1 ? parts[0]! : concat(...parts);
        };
        const resolvePassphrase = async (): Promise<string> => {
          if (passphraseFile) {
            const raw = await readLimitedFile(context, pathPosix.resolve(context.cwd, passphraseFile), maxBytes);
            return textDecoder.decode(raw).replace(/\r?\n[\s\S]*$/, "");
          }
          if (passphrase !== undefined) return passphrase;
          if (passphraseFd === "0" && positionals.length > 0) {
            const raw = await collectSourceBytes(context.stdin, maxBytes, context.signal);
            return textDecoder.decode(raw).replace(/\r?\n[\s\S]*$/, "");
          }
          return "";
        };

        if (quickGenKey) {
          const [uid, algorithm, usage, expiry] = positionals;
          if (!uid || positionals.length > 4) {
            throw new PublicDiagnostic("usage: --quick-generate-key USER-ID [ed25519 [sign [never|0]]]");
          }
          if (algorithm !== undefined && algorithm !== "ed25519") {
            throw new PublicDiagnostic("unsupported key algorithm: only ed25519 is supported");
          }
          if (usage !== undefined && usage !== "sign") {
            throw new PublicDiagnostic("unsupported key usage: only sign is supported");
          }
          if (expiry !== undefined && expiry !== "never" && expiry !== "0") {
            throw new PublicDiagnostic("unsupported key expiry: only never or 0 is supported");
          }
          if ((passphrase !== undefined && passphrase !== "") || passphraseFile !== undefined || passphraseFd !== undefined) {
            throw new PublicDiagnostic("passphrase-protected key generation is not supported");
          }
          if (symmetric || encrypt || decrypt || detachSign || inlineSign || clearSign || verify || listKeys || exportKeys || importKeys) {
            throw new PublicDiagnostic("conflicting key generation operation");
          }
          const key = await generateKey(context, keyringPath, uid, algorithm === undefined && usage === undefined);
          await writeText(context.stdout, `pub   ed25519/${key.keyIdHex} 2026-09-28 [SC]\nuid                 [unknown] ${key.uid}\n`);
          return { exitCode: 0 };
        }

        if (encrypt) {
          if (symmetric || decrypt || detachSign || inlineSign || clearSign || verify) throw new PublicDiagnostic("conflicting commands");
          if (!recipients.length || recipients.some(value => !value)) throw new PublicDiagnostic("encryption failed: No recipient");
          if (positionals.length > 1) throw new PublicDiagnostic("encryption accepts one input file");
          const keys = await loadKeyring(context, keyringPath);
          const certs = [];
          for (const recipient of recipients) {
            const matching = [];
            for (const key of keys) if (await matchesSelectors(key, [recipient])) matching.push(key);
            if (matching.length !== 1) throw new PublicDiagnostic(`${recipient}: ${matching.length ? "Ambiguous name" : "No public key"}`);
            const cert = await certificate(matching[0]!);
            if (!cert.encryptionFingerprint.length) throw new PublicDiagnostic(`${recipient}: Unusable public key`);
            certs.push(cert.bytes);
          }
          const payload = await signedData(positionals);
          await yieldTurn(context.signal);
          const raw = encryptMessage(concat(...certs), payload);
          await yieldTurn(context.signal);
          const encrypted = armor ? textEncoder.encode(armorPacket("MESSAGE", raw)) : raw;
          const target = outFile ?? (positionals[0] && positionals[0] !== "-" ? `${positionals[0]}${armor ? ".asc" : ".gpg"}` : undefined);
          if (target && target !== "-") {
            const mask = Reflect.get(context.fs, creationUmask);
            await writeFileOutput(context, encrypted, data => writeFuseFile(context.fs, pathPosix.resolve(context.cwd, target), data,
              {signal: context.signal, mode: 0o666 & ~(typeof mask === "number" ? mask : 0o022), flag: overwrite ? "w" : "wx"}));
          } else await context.stdout.write(encrypted);
          if (statusFd === "1" || statusFd === "2") await writeText(statusFd === "1" ? context.stdout : context.stderr,
            "[GNUPG:] BEGIN_ENCRYPTION 2 9\n[GNUPG:] END_ENCRYPTION\n");
          return {exitCode: 0};
        }

        if (symmetric) {
          const secret = await resolvePassphrase();
          const payload = positionals[0] && positionals[0] !== "-"
            ? await readLimitedFile(context, pathPosix.resolve(context.cwd, positionals[0]), maxBytes)
            : await collectSourceBytes(context.stdin, maxBytes, context.signal);
          const encrypted = await encryptSymmetric(payload, secret, armor, context.signal);
          const targetOut = outFile ?? (positionals[0] && positionals[0] !== "-" ? `${positionals[0]}${armor ? ".asc" : ".gpg"}` : undefined);
          if (targetOut && targetOut !== "-") {
            await writeFileOutput(context, encrypted, data =>
              writeFuseFile(context.fs, pathPosix.resolve(context.cwd, targetOut), data, { signal: context.signal, flag: overwrite ? "w" : "wx" }),
            );
          } else {
            await context.stdout.write(encrypted);
          }
          return { exitCode: 0 };
        }

        if (decrypt) {
          const secret = await resolvePassphrase();
          const payload = positionals[0] && positionals[0] !== "-"
            ? await readLimitedFile(context, pathPosix.resolve(context.cwd, positionals[0]), maxBytes)
            : await collectSourceBytes(context.stdin, maxBytes, context.signal);
          const bytes = payload[0] === 45
            ? base64ToBytes(textDecoder.decode(payload).split("\n").map(l => l.trim()).filter(l => !l.startsWith("-----") && !l.startsWith("=") && !l.includes(":")).join(""))
            : payload;
          let decrypted: Uint8Array | undefined;
          const legacy = SYM_MAGIC.every((byte, index) => bytes[index] === byte);
          if (legacy) decrypted = await decryptSymmetric(bytes, secret, context.signal);
          else {
            for (const key of await loadKeyring(context, keyringPath)) {
              if (!key.encryptionSecretHex) continue;
              const secret = fromHex(key.encryptionSecretHex);
              try {
                await yieldTurn(context.signal);
                decrypted = decryptMessage((await certificate(key)).bytes, secret, bytes, maxBytes);
              } finally { secret.fill(0); }
              if (decrypted) break;
            }
            if (!decrypted) throw new PublicDiagnostic("decryption failed: No matching secret key, invalid message, or buffer limit exceeded");
          }
          await yieldTurn(context.signal);
          if (outFile && outFile !== "-") {
            await writeFileOutput(context, decrypted, data =>
              writeFuseFile(context.fs, pathPosix.resolve(context.cwd, outFile!), data, { signal: context.signal, flag: overwrite ? "w" : "wx" }),
            );
          } else {
            await context.stdout.write(decrypted);
          }
          if (!legacy && (statusFd === "1" || statusFd === "2")) await writeText(statusFd === "1" ? context.stdout : context.stderr,
            "[GNUPG:] DECRYPTION_OKAY\n[GNUPG:] GOODMDC\n[GNUPG:] END_DECRYPTION\n");
          return { exitCode: 0 };
        }


        if (listKeys) {
          const keys = await loadKeyring(context, keyringPath);
          const lines: string[] = [];
          for (const k of keys) {
            if (listSecret && !k.seedHex) continue;
            const cert = k.certHex || k.seedHex ? await certificate(k) : undefined;
            const fp = cert ? bytesToHex(cert.fp).toUpperCase() : "";
            if (!await matchesSelectors(k, positionals, fp)) continue;
            const expired = cert?.expires !== undefined && cert.expires <= Date.now() / 1000;
            const kind = listSecret ? "sec" : "pub";
            const validity = cert?.revoked ? "r" : expired ? "e" : "-";
            const algorithm = cert?.algorithm ?? 22, bits = cert?.bits ?? 255;
            const name = algorithm === 22 ? "ed25519" : algorithm === 19 ? `nistp${bits}` : `rsa${bits}`;
            if (withColons) {
              lines.push(`${kind}:${validity}:${bits}:${algorithm}:${k.keyIdHex}:${cert?.created ?? ""}:${cert?.expires ?? ""}::-:::${expired ? "sc" : "scSC"}:::::${algorithm === 19 || algorithm === 22 ? name : ""}:::0:`);
              if (fp) lines.push(`fpr:::::::::${fp}:`);
              for (const uid of cert?.uids ?? [k.uid]) {
                const escaped = Array.from(uid, c => c === ":" || c === "\\" || c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127 ? "\\x" + c.charCodeAt(0).toString(16).padStart(2, "0") : c).join("");
                lines.push(`uid:${validity}::::${cert?.certified ?? ""}::::${escaped}::::::::::0:`);
              }
            } else {
              const date = (t: number) => new Date(t * 1000).toISOString().slice(0, 10);
              const end = cert?.expires ? ` [${expired ? "expired" : "expires"}: ${date(cert.expires)}]` : "";
              const label = cert?.revoked ? "revoked" : expired ? "expired" : "unknown";
              lines.push(`${kind}   ${name} ${cert ? date(cert.created) : ""} [SC]${cert?.revoked ? " [revoked]" : end}`,
                "      " + (fp || k.keyIdHex));
              for (const uid of cert?.uids ?? [k.uid]) lines.push(`uid           [${label.padStart(8)}] ${uid}`);
              lines.push("");
            }
          }
          await writeText(context.stdout, lines.length > 0 ? `${lines.join("\n")}\n` : "");
          return { exitCode: 0 };
        }

        if (exportKeys) {
          const keys = [];
          for (const k of await loadKeyring(context, keyringPath)) {
            if (await matchesSelectors(k, positionals)) keys.push(k);
          }
          if (!keys.length) {
            if (!quiet) await writeText(context.stderr, "gpg: WARNING: nothing exported\n");
            return { exitCode: 0 };
          }
          const certs = [];
          for (const k of keys) certs.push((await certificate(k)).bytes);
          const raw = concat(...certs);
          const bytes = armor ? textEncoder.encode(armorPacket("PUBLIC KEY BLOCK", raw)) : raw;
          if (outFile && outFile !== "-") {
            await writeFileOutput(context, bytes, data =>
              writeFuseFile(context.fs, pathPosix.resolve(context.cwd, outFile!), data, { signal: context.signal, flag: overwrite ? "w" : "wx" }));
          } else {
            await context.stdout.write(bytes);
          }
          return { exitCode: 0 };
        }

        if (importKeys) {
          let processed = 0, added = 0, unchanged = 0;
          for (const path of positionals.length ? positionals : ["-"]) {
            const input = path !== "-"
              ? await readLimitedFile(context, pathPosix.resolve(context.cwd, path), maxBytes)
              : await collectSourceBytes(context.stdin, maxBytes, context.signal);
            const bytes = input[0] === 45
              ? base64ToBytes(textDecoder.decode(input).split("\n").map(l => l.trim()).filter(l => !l.startsWith("-----") && !l.startsWith("=") && !l.includes(":")).join(""))
              : input;
            const existing = await loadKeyring(context, keyringPath);
            const previous = [...existing];
            if (bytes[0] === 0xc2 || (bytes[0]! & 0xfc) === 0x88) {
              let updated = false;
              for (const key of existing) {
                if (!key.certHex) continue;
                const merged = mergeCertificates(fromHex(key.certHex), bytes);
                if (!merged) continue;
                existing[existing.indexOf(key)] = {...key, certHex: bytesToHex(merged)};
                updated = true;
              }
              if (!updated) throw new PublicDiagnostic("no matching key for revocation certificate");
              await saveKeyring(context, keyringPath, existing, previous);
              await writeText(context.stderr, "gpg: revocation certificate imported\n");
              continue;
            }
            const secretKey = bytes[0] === 0xc5 || (bytes[0]! & 0xfc) === 0x94 ? importSecretKey(bytes) : undefined;
            let imported: StoredGpgKey[];
            try {
              imported = bytes[0] === 91
              ? (JSON.parse(textDecoder.decode(bytes)) as StoredGpgKey[]).map(({uid, pubHex, keyIdHex}) => ({uid, pubHex, keyIdHex}))
              : (await readCertificates(secretKey?.certificate ?? bytes)).map(c => ({uid: c.uid, keyIdHex: bytesToHex(c.fp.subarray(12)).toUpperCase(),
                pubHex: bytesToHex(c.publicKey), certHex: bytesToHex(c.bytes),
                ...(secretKey ? {seedHex: bytesToHex(secretKey.seed), encryptionSecretHex: bytesToHex(secretKey.secret), signingSecrets: Object.fromEntries(secretKey.signers.map(s => [bytesToHex(s.fp), bytesToHex(s.secret)]))} : {})}));
            } finally { secretKey?.seed.fill(0); secretKey?.secret.fill(0); for (const signer of secretKey?.signers ?? []) signer.secret.fill(0); }
            for (const key of imported) {
              if (typeof key.uid !== "string" || typeof key.keyIdHex !== "string" || typeof key.pubHex !== "string") throw new PublicDiagnostic("invalid public key");
              const index = existing.findIndex(e => e.keyIdHex === key.keyIdHex);
              processed++;
              if (index < 0) { existing.push(key); added++; }
              else {
                const old = existing[index]!;
                const merged = old.certHex && key.certHex ? mergeCertificates(fromHex(old.certHex), fromHex(key.certHex)) : undefined;
                if (old.certHex && key.certHex && !merged) throw new PublicDiagnostic("invalid certificate update");
                const combined = {...old, ...key, ...(merged ? {certHex: bytesToHex(merged)} : {})};
                if (old.signingSecrets || key.signingSecrets) combined.signingSecrets = {...old.signingSecrets, ...key.signingSecrets};
                if (merged) combined.uid = (await readCertificates(merged))[0]!.uid;
                if (JSON.stringify(combined) === JSON.stringify(old)) unchanged++;
                existing[index] = combined;
              }
            }
            await saveKeyring(context, keyringPath, existing, previous);
          }
          if (!quiet) await writeText(context.stderr, `gpg: Total number processed: ${processed}\n`
            + (added ? `gpg:               imported: ${added}\n` : "")
            + (unchanged ? `gpg:              unchanged: ${unchanged}\n` : ""));
          return { exitCode: 0 };
        }

        if (detachSign || inlineSign || clearSign) {
          if (!detachSign && positionals.length > 1) throw new PublicDiagnostic("signing accepts one input file");
          const payload = await signedData(positionals);
          let key: StoredGpgKey | undefined;
          for (const k of await loadKeyring(context, keyringPath)) {
            if (k.seedHex && (signerUid === undefined || await matchesSelectors(k, [signerUid]))) { key = k; break; }
          }
          if (!key) {
            const who = signerUid === undefined ? "no default secret key" : `skipped "${signerUid}"`;
            await writeText(context.stderr, `gpg: ${who}: No secret key\ngpg: signing failed: No secret key\n`);
            return { exitCode: 2 };
          }
          const cert = await certificate(key);
          const time = Math.floor(Date.now() / 1000);
          if (cert.revoked || (cert.expires !== undefined && cert.expires <= time)) throw new PublicDiagnostic("Unusable secret key");
          const forced = signerUid?.endsWith("!") ? signerUid.slice(0, -1).toLowerCase().replace(/^0x/u, "") : undefined;
          const signer = [...cert.signers].reverse().find(s => !s.revoked && (s.expires === undefined || s.expires > time)
            && (forced === undefined || bytesToHex(s.fp).endsWith(forced))
            && (key.signingSecrets?.[bytesToHex(s.fp)] || (bytesToHex(s.fp) === bytesToHex(cert.fp) && key.seedHex)));
          if (!signer) throw new PublicDiagnostic("Unusable secret key");
          const secretHex = key.signingSecrets?.[bytesToHex(signer.fp)] ?? key.seedHex!;
          const seed = fromHex(secretHex);
          const algorithm = signer.publicKey.length === 32 ? 22 : signer.publicKey[5]!;
          let packet: Uint8Array;
          const kind = clearSign || textMode ? 1 : 0;
          try { packet = await sign(kind, signer.fp, time, seed, clearSign ? cleartextPayload(payload) : payload, signer.publicKey); }
          finally { seed.fill(0); }
          if (!detachSign && !clearSign) packet = attachSignature(packet, textMode ? canonicalText(payload) : payload, time);
          const signature = clearSign ? cleartextMessage(payload, armorPacket("SIGNATURE", packet))
            : armor ? textEncoder.encode(armorPacket(detachSign ? "SIGNATURE" : "MESSAGE", packet)) : packet;
          const last = positionals.at(-1);
          const dest = outFile ?? (last && last !== "-" ? last + (armor || clearSign ? ".asc" : detachSign ? ".sig" : ".gpg") : undefined);
          if (dest !== undefined && dest !== "-") {
            const mask = Reflect.get(context.fs, creationUmask);
            const mode = 0o666 & ~(typeof mask === "number" ? mask : 0o022);
            try {
              await writeFileOutput(context, signature, data =>
                writeFuseFile(context.fs, pathPosix.resolve(context.cwd, dest), data, { signal: context.signal, mode, flag: overwrite ? "w" : "wx" }));
            } catch (e) {
              if (e instanceof FsError && e.code === "EEXIST") throw new PublicDiagnostic("signing failed: File exists");
              throw e;
            }
          }
          if (statusFd === "1" || statusFd === "2") {
            await writeText(statusFd === "1" ? context.stdout : context.stderr,
              `[GNUPG:] SIG_CREATED ${clearSign ? "C" : detachSign ? "D" : "S"} ${algorithm} ${signer.hashAlgorithm} 0${kind} ${time} ${bytesToHex(signer.fp).toUpperCase()}\n`);
          }
          if (dest === "-" || dest === undefined) await context.stdout.write(signature);
          return { exitCode: 0 };
        }

        if (verify) {
          const sigPath = positionals[0] ?? "-";
          const signature = await signedData([sigPath]);
          if (!signature.length) throw new PublicDiagnostic("verify signatures failed: Unknown system error");
          const cleartext = readCleartext(signature);
          let raw = cleartext?.signature ?? signature;
          raw = raw[0]! & 128 ? raw : base64ToBytes(textDecoder.decode(raw)
            .split("\n").map(l => l.trim()).filter(l => !l.startsWith("-----") && !l.startsWith("=") && !l.includes(":")).join(""));
          let packets: Uint8Array[];
          let dataBytes = cleartext?.payload;
          if (cleartext) {
            packets = readSignatures(raw);
            if (positionals.length > 1) throw new PublicDiagnostic("not a detached signature");
          } else {
            try { packets = readSignatures(raw); }
            catch {
              const message = readSignedMessage(raw, maxBytes);
              packets = readSignatures(message.signature);
              dataBytes = message.payload;
              if (positionals.length > 1) throw new PublicDiagnostic("not a detached signature");
            }
          }
          if (dataBytes === undefined && positionals.length > 1) {
            dataBytes = await signedData(positionals.slice(1));
          } else if (dataBytes === undefined) {
            const suffix = [".sig", ".asc", ".sign"].find(ext => sigPath.endsWith(ext));
            const sibling = suffix && sigPath.slice(0, -suffix.length);
            if (!batch && sibling) {
              try {
                dataBytes = await readLimitedFile(context, pathPosix.resolve(context.cwd, sibling), maxBytes);
              } catch (error) {
                if (!(error instanceof FsError && error.code === "ENOENT")) throw error;
              }
              if (dataBytes) await writeText(context.stderr, `gpg: assuming signed data in '${sibling}'\n`);
            }
            if (!dataBytes) {
              await writeText(context.stderr, "gpg: no signed data\ngpg: can't hash datafile: No data\n");
              return { exitCode: 2 };
            }
          }
          const keys = await loadKeyring(context, keyringPath);
          let exitCode = 0;
          for (const packet of packets) {
            const res = await verifyOpenPgpDetachedSignature(packet, dataBytes, keys, Boolean(cleartext));
            if (!res.valid) {
              if (statusFd === "1" || statusFd === "2") {
                await writeText(statusFd === "1" ? context.stdout : context.stderr, res.missingKey
                  ? `[GNUPG:] ERRSIG ${res.errorSig}\n[GNUPG:] NO_PUBKEY ${res.keyIdHex}\n`
                  : `[GNUPG:] BADSIG ${res.keyIdHex} ${res.signerUid}\n`);
              }
              await writeText(context.stderr, res.missingKey ? "gpg: Can't check signature: No public key\n"
                : `gpg: BAD signature from "${res.signerUid}"\n`);
              exitCode = Math.max(exitCode, res.missingKey ? 2 : 1);
              continue;
            }
            if (statusFd === "1" || statusFd === "2") {
              const status = res.revoked ? "REVKEYSIG" : res.expired ? "EXPKEYSIG" : "GOODSIG";
              await writeText(statusFd === "1" ? context.stdout : context.stderr,
                `${res.expired ? `[GNUPG:] KEYEXPIRED ${res.expired}\n` : ""}[GNUPG:] ${status} ${res.keyIdHex} ${res.signerUid}\n[GNUPG:] VALIDSIG ${res.validSig ?? `${res.keyIdHex} 2026-09-28 1609459200`}\n`);
            }
            const algorithm = res.algorithm === 19 ? "ECDSA" : res.algorithm && res.algorithm !== 22 ? "RSA" : "EDDSA";
            await writeText(context.stderr,
              `gpg: Signature made using ${algorithm} key ${res.keyIdHex}\ngpg: Good signature from "${res.signerUid}" [${res.revoked ? "revoked" : res.expired ? "expired" : "unknown"}]\n`);
          }
          return { exitCode };
        }

        await writeText(context.stdout, "gpg (GnuPG) 2.4.5 (safe-bash)\n");
        return { exitCode: 0 };
      } catch (err) {
        context.signal.throwIfAborted();
        const msg = err instanceof Error ? err.message : String(err);
        await writeText(context.stderr, `gpg: ${msg}\n`);
        return { exitCode: 2 };
      }
    },
  };
}

export function createGpgCommands(options: GpgCommandsOptions = {}): readonly CommandDefinition[] {
  return [createGpgCommand(options)];
}

export function gpgCommands(options: GpgCommandsOptions = {}): VirtualShellPlugin {
  const commands = createGpgCommands(options);
  const replace = options.replace ?? false;
  return {
    name: "gpg-commands",
    setup(host) {
      if (!replace) {
        for (const command of commands) {
          if (host.commands.has(command.name)) throw new Error(`Command already registered: ${command.name}`);
        }
      }
      for (const command of commands) host.commands.register(command, { replace });
    },
  };
}
