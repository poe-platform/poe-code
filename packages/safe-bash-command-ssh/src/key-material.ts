import {decodeBase64, encodeBase64} from "safe-bash-byte-codec-engine";
import {RustHash} from "safe-bash-checksum-engine/hash";
import {PublicDiagnostic} from "safe-bash-contracts/diagnostics";

const encoder = new TextEncoder(), decoder = new TextDecoder();
export const text = (bytes: Uint8Array): string => decoder.decode(bytes);
export function concat(...parts: Uint8Array[]): Uint8Array {
  const bytes = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const part of parts) {bytes.set(part, offset); offset += part.length;}
  return bytes;
}
export function uint(value: number | bigint, width = 4): Uint8Array {
  const bytes = new Uint8Array(width), view = new DataView(bytes.buffer);
  if (width === 8) view.setBigUint64(0, BigInt(value)); else view.setUint32(0, Number(value));
  return bytes;
}
export function field(value: string | Uint8Array): Uint8Array {
  const bytes = typeof value === "string" ? encoder.encode(value) : value;
  return concat(uint(bytes.length), bytes);
}
export class Reader {
  offset = 0;
  constructor(readonly bytes: Uint8Array) {}
  take(length: number): Uint8Array {
    if (!Number.isSafeInteger(length) || length < 0 || length > this.bytes.length - this.offset) throw new PublicDiagnostic("invalid SSH key data");
    const value = this.bytes.subarray(this.offset, this.offset + length); this.offset += length; return value;
  }
  number(): number {const b = this.take(4); return new DataView(b.buffer, b.byteOffset, 4).getUint32(0);}
  bigint(): bigint {const b = this.take(8); return new DataView(b.buffer, b.byteOffset, 8).getBigUint64(0);}
  field(): Uint8Array {return this.take(this.number());}
  end(): void {if (this.offset !== this.bytes.length) throw new PublicDiagnostic("trailing SSH key data");}
}
export interface Certificate {
  serial: bigint; kind: number; id: string; principals: string[]; after: bigint; before: bigint;
  critical: Map<string, Uint8Array>; extensions: Map<string, Uint8Array>; ca: PublicKey; signature: Uint8Array;
}
export interface PublicKey {
  type: string; name: string; bits: number; blob: Uint8Array; plain: Uint8Array; parts: Uint8Array[]; comment: string; cert?: Certificate;
}
function positive(bytes: Uint8Array): number {
  if (!bytes.length || bytes[0]! >= 128 || (bytes[0] === 0 && (bytes.length === 1 || bytes[1]! < 128))) throw new PublicDiagnostic("invalid SSH key integer");
  const offset = bytes[0] === 0 ? 1 : 0;
  return (bytes.length - offset - 1) * 8 + 32 - Math.clz32(bytes[offset]!);
}
export function parseKey(blob: Uint8Array, comment = "", allowCertificate = true): PublicKey {
  const r = new Reader(blob), type = text(r.field());
  const certificate = type.endsWith("-cert-v01@openssh.com");
  if (certificate && !allowCertificate) throw new PublicDiagnostic("invalid certificate authority key");
  const base = certificate ? type.replace("-cert-v01@openssh.com", type.startsWith("sk-") ? "@openssh.com" : "") : type;
  if (certificate) r.field();
  const parts: Uint8Array[] = [];
  const get = () => {const value = r.field(); parts.push(value); return value;};
  let name: string, bits: number;
  if (base === "ssh-ed25519" || base === "sk-ssh-ed25519@openssh.com") {
    if (get().length !== 32) throw new PublicDiagnostic("invalid Ed25519 key");
    name = base.startsWith("sk-") ? "ED25519-SK" : "ED25519"; bits = 256;
    if (base.startsWith("sk-")) get();
  } else if (base === "ssh-rsa") {
    positive(get()); bits = positive(get()); name = "RSA";
  } else if (base === "ssh-dss") {
    bits = positive(get()); positive(get()); positive(get()); positive(get()); name = "DSA";
  } else if (base.startsWith("ecdsa-sha2-") || base === "sk-ecdsa-sha2-nistp256@openssh.com") {
    const curve = text(get()), point = get();
    bits = ({nistp256: 256, nistp384: 384, nistp521: 521} as Record<string, number>)[curve] ?? 0;
    if (!bits || !base.includes("ecdsa-sha2-" + curve) || point[0] !== 4 || point.length !== 1 + 2 * Math.ceil(bits / 8)) throw new PublicDiagnostic("invalid ECDSA key");
    name = base.startsWith("sk-") ? "ECDSA-SK" : "ECDSA";
    if (base.startsWith("sk-")) get();
  } else throw new PublicDiagnostic("unsupported SSH key type: " + type);
  const plain = concat(field(base), ...parts.map(field));
  const key: PublicKey = {type, name: name + (certificate ? "-CERT" : ""), bits, blob, plain, parts, comment};
  if (certificate) {
    const serial = r.bigint(), kind = r.number(), id = text(r.field()), principals: string[] = [];
    if (kind !== 1 && kind !== 2) throw new PublicDiagnostic("invalid certificate type");
    const names = new Reader(r.field()); while (names.offset < names.bytes.length) principals.push(text(names.field()));
    const after = r.bigint(), before = r.bigint();
    const options = () => {
      const data = new Reader(r.field()), result = new Map<string, Uint8Array>();
      let previous = "";
      while (data.offset < data.bytes.length) {
        const name = text(data.field()); if (!name || name <= previous) throw new PublicDiagnostic("invalid certificate options");
        result.set(name, data.field()); previous = name;
      }
      return result;
    };
    const critical = options(), extensions = options(); r.field();
    const ca = parseKey(r.field(), "", false), signature = r.field();
    const sig = new Reader(signature); sig.field(); sig.field(); sig.end();
    key.cert = {serial, kind, id, principals, after, before, critical, extensions, ca, signature};
  }
  r.end(); return key;
}
function words(line: string): {value: string; end: number}[] {
  const result: {value: string; end: number}[] = [];
  let value = "", quote = false, escape = false;
  for (let i = 0; i <= line.length; i++) {
    const ch = line[i];
    if (ch === undefined || (!quote && (ch === " " || ch === "\t" || ch === "\r"))) {
      if (value) result.push({value, end: i}); value = ""; continue;
    }
    value += ch;
    if (!escape && ch === '"') quote = !quote;
    escape = !escape && ch === "\\";
  }
  return quote ? [] : result;
}
export function* publicKeys(content: string): Generator<PublicKey> {
  if (content.trimStart().startsWith("-----BEGIN OPENSSH PRIVATE KEY-----")) {
    const bytes = decodeBase64(content.split("\n").filter(l => !l.startsWith("-----")).join(""));
    try {
      const r = new Reader(bytes);
      if (text(r.take(15)) !== "openssh-key-v1\0") throw new PublicDiagnostic("invalid OpenSSH private key");
      const cipher = text(r.field()); r.field(); r.field();
      if (r.number() !== 1) throw new PublicDiagnostic("invalid OpenSSH key count");
      // The public section is available even when the private section is encrypted.
      const key = parseKey(r.field().slice()), privateBytes = r.field(); r.end();
      if (cipher === "none") {
        const privateKey = new Reader(privateBytes);
        if (privateKey.number() !== privateKey.number() || text(privateKey.field()) !== key.type) throw new PublicDiagnostic("invalid OpenSSH private key");
        const fields = key.type === "ssh-rsa" ? 6 : key.type === "ssh-dss" ? 5 : key.type === "ssh-ed25519" ? 2 : key.type.startsWith("ecdsa-sha2-") ? 3 : 0;
        if (fields) {
          for (let i = 0; i < fields; i++) privateKey.field();
          key.comment = text(privateKey.field());
          for (let pad = 1; privateKey.offset < privateBytes.length; pad++) if (privateKey.take(1)[0] !== pad) throw new PublicDiagnostic("invalid OpenSSH private key padding");
        }
      }
      yield key;
    } finally {bytes.fill(0);}
    return;
  }
  for (const line of content.split("\n")) {
    if (!line.trim() || line.trimStart().startsWith("#")) continue;
    const tokens = words(line);
    for (let i = 0; i < Math.min(3, tokens.length - 1); i++) {
      const type = tokens[i]!.value;
      if (!type.startsWith("ssh-") && !type.startsWith("ecdsa-") && !type.startsWith("sk-")) continue;
      try {
        const b64 = tokens[i + 1]!.value, blob = decodeBase64(b64);
        if (encodeBase64(blob).replace(/=+$/, "") !== b64.replace(/=+$/, "")) break;
        const key = parseKey(blob, line.slice(tokens[i + 1]!.end).trim());
        if (key.type === type) yield key;
      } catch { /* OpenSSH skips malformed records while scanning a public key file. */ }
      break;
    }
  }
}
export function fingerprint(key: PublicKey, algorithm: "sha256" | "md5" = "sha256"): string {
  const digest = new RustHash(algorithm).update(key.plain).digest();
  return algorithm === "md5" ? "MD5:" + [...digest].map(b => b.toString(16).padStart(2, "0")).join(":")
    : algorithm.toUpperCase() + ":" + encodeBase64(digest).replace(/=+$/, "");
}
export function bubblebabble(key: PublicKey): string {
  const bytes = new RustHash("sha1").update(key.plain).digest();
  const vowels = "aeiouy", consonants = "bcdfghklmnprstvzx";
  let seed = 1, result = "x";
  for (let i = 0; i <= bytes.length; i += 2) {
    if (i < bytes.length) {
      const a = bytes[i]!, b = bytes[i + 1]!;
      result += vowels[(((a >> 6) & 3) + seed) % 6]! + consonants[(a >> 2) & 15]! + vowels[((a & 3) + Math.floor(seed / 6)) % 6]!;
      result += consonants[(b >> 4) & 15]! + "-" + consonants[b & 15]!;
      seed = (seed * 5 + a * 7 + b) % 36;
    } else result += vowels[seed % 6]! + consonants[16]! + vowels[Math.floor(seed / 6)]!;
  }
  return result + "x";
}
export function randomArt(key: PublicKey, algorithm: "sha256" | "md5"): string {
  const grid = new Uint8Array(17 * 9), symbols = " .o+=*BOX@%&#/^SE";
  let x = 8, y = 4;
  for (const byte of new RustHash(algorithm).update(key.plain).digest()) {
    for (let b = byte, i = 0; i < 4; i++, b >>= 2) {
      x = Math.max(0, Math.min(16, x + (b & 1 ? 1 : -1)));
      y = Math.max(0, Math.min(8, y + (b & 2 ? 1 : -1)));
      grid[y * 17 + x] = Math.min(14, grid[y * 17 + x]! + 1);
    }
  }
  grid[4 * 17 + 8] = 15; grid[y * 17 + x] = 16;
  const border = (label: string) => {const tag = `[${label}]`; const left = Math.floor((17 - tag.length) / 2); return "+" + "-".repeat(Math.max(0, left)) + tag + "-".repeat(Math.max(0, 17 - tag.length - left)) + "+\n";};
  let result = border(`${key.name} ${key.bits}`);
  for (let row = 0; row < 9; row++) result += "|" + [...grid.subarray(row * 17, row * 17 + 17)].map(b => symbols[b]).join("") + "|\n";
  return result + border(algorithm.toUpperCase());
}

// DER is used only for public-key interchange; private keys never enter this path.
function der(tag: number, bytes: Uint8Array): Uint8Array {
  const length: number[] = [];
  for (let n = bytes.length; n; n = Math.floor(n / 256)) length.unshift(n & 255);
  return concat(Uint8Array.of(tag, ...(bytes.length < 128 ? [bytes.length] : [128 + length.length, ...length])), bytes);
}
function readDer(r: Reader, tag: number): Uint8Array {
  if (r.take(1)[0] !== tag) throw new PublicDiagnostic("invalid public key DER tag");
  let length = r.take(1)[0]!;
  if (length >= 128) {
    const count = length & 127; if (!count || count > 4) throw new PublicDiagnostic("invalid public key DER length");
    length = 0; for (const byte of r.take(count)) length = length * 256 + byte;
  }
  return r.take(length);
}
const rsaOid = Uint8Array.of(42, 134, 72, 134, 247, 13, 1, 1, 1), ecOid = Uint8Array.of(42, 134, 72, 206, 61, 2, 1);
const curves: Record<string, Uint8Array> = {nistp256: Uint8Array.of(42, 134, 72, 206, 61, 3, 1, 7), nistp384: Uint8Array.of(43, 129, 4, 0, 34), nistp521: Uint8Array.of(43, 129, 4, 0, 35)};
export function exportKey(key: PublicKey, format: string): string {
  if (format.toUpperCase() === "RFC4716") return `---- BEGIN SSH2 PUBLIC KEY ----\nComment: "${key.bits}-bit ${key.name}"\n${encodeBase64(key.plain, 70)}\n---- END SSH2 PUBLIC KEY ----\n`;
  let data: Uint8Array, label = "PUBLIC KEY";
  if (key.type === "ssh-rsa") {
    data = der(48, concat(der(2, key.parts[1]!), der(2, key.parts[0]!)));
    if (format.toUpperCase() === "PEM") label = "RSA PUBLIC KEY";
    else data = der(48, concat(der(48, concat(der(6, rsaOid), der(5, new Uint8Array()))), der(3, concat(Uint8Array.of(0), data))));
  } else if (key.type.startsWith("ecdsa-sha2-")) {
    data = der(48, concat(der(48, concat(der(6, ecOid), der(6, curves[text(key.parts[0]!)]!))), der(3, concat(Uint8Array.of(0), key.parts[1]!))));
  } else throw new PublicDiagnostic("unsupported key type for " + format + " export");
  return `-----BEGIN ${label}-----\n${encodeBase64(data, 64)}\n-----END ${label}-----\n`;
}
export function importKey(content: string, format: string): PublicKey {
  const rfc = format.toUpperCase() === "RFC4716", lines = content.trim().split("\n").map(l => l.trim());
  const label = rfc ? "SSH2 PUBLIC KEY" : format.toUpperCase() === "PEM" ? "RSA PUBLIC KEY" : "PUBLIC KEY";
  const hyphens = rfc ? "---- " : "-----", suffix = rfc ? " ----" : "-----";
  if (lines.shift() !== hyphens + "BEGIN " + label + suffix || lines.pop() !== hyphens + "END " + label + suffix) throw new PublicDiagnostic("invalid " + format + " public key");
  let body = "", continuation = false;
  for (const line of lines) {
    if (rfc && (continuation || line.includes(":"))) {continuation = line.endsWith("\\"); continue;}
    body += line;
  }
  const bytes = decodeBase64(body);
  if (encodeBase64(bytes) !== body) throw new PublicDiagnostic("invalid public key base64");
  if (rfc) return parseKey(bytes);
  const outer = new Reader(bytes), root = new Reader(readDer(outer, 48)); outer.end();
  let key: PublicKey;
  const rsa = (r: Reader) => {const n = readDer(r, 2), e = readDer(r, 2); r.end(); return parseKey(concat(field("ssh-rsa"), field(e), field(n)));};
  if (format.toUpperCase() === "PEM") return rsa(root);
  const algorithm = new Reader(readDer(root, 48)), oid = readDer(algorithm, 6);
  const is = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((v, i) => v === b[i]);
  if (is(oid, rsaOid)) {
    if (algorithm.offset < algorithm.bytes.length) {if (readDer(algorithm, 5).length) throw new PublicDiagnostic("invalid RSA parameters");}
    const bits = new Reader(readDer(root, 3)); if (bits.take(1)[0] !== 0) throw new PublicDiagnostic("invalid public key bit string");
    key = rsa(new Reader(readDer(bits, 48))); bits.end();
  } else if (is(oid, ecOid)) {
    const curveOid = readDer(algorithm, 6), curve = Object.keys(curves).find(n => is(curves[n]!, curveOid));
    if (!curve) throw new PublicDiagnostic("unsupported ECDSA curve");
    const bits = readDer(root, 3); if (bits[0] !== 0) throw new PublicDiagnostic("invalid public key bit string");
    key = parseKey(concat(field("ecdsa-sha2-" + curve), field(curve), field(bits.subarray(1))));
  } else throw new PublicDiagnostic("unsupported public key algorithm");
  algorithm.end(); root.end(); return key;
}
