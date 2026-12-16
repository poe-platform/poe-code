import { opCrypto } from "./crypto.js";
import type { OpObjectBackendOptions } from "./types.js";

function concat(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(parts.reduce((length, part) => length + part.length, 0));
  let offset = 0;
  for (const part of parts) { bytes.set(part, offset); offset += part.length; }
  return bytes;
}

function base64(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes));
}

function decode(value: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(value.split("-").join("+").split("_").join("/")), character => character.charCodeAt(0));
}

function uint32(value: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, value);
  return bytes;
}

function sshString(value: string | Uint8Array): Uint8Array<ArrayBuffer> {
  const bytes = typeof value === "string" ? new TextEncoder().encode(value) : value;
  return concat(uint32(bytes.length), bytes);
}

function integer(value: string): Uint8Array<ArrayBuffer> {
  const bytes = decode(value);
  return bytes[0]! & 128 ? concat(new Uint8Array([0]), bytes) : bytes;
}

function publicBlob(key: JsonWebKey): Uint8Array<ArrayBuffer> {
  return key.kty === "RSA"
    ? concat(sshString("ssh-rsa"), sshString(integer(key.e!)), sshString(integer(key.n!)))
    : concat(sshString("ssh-ed25519"), sshString(decode(key.x!)));
}

function pem(label: string, bytes: Uint8Array): string {
  const encoded = base64(bytes);
  const lines = [];
  for (let offset = 0; offset < encoded.length; offset += 64) lines.push(encoded.slice(offset, offset + 64));
  return `-----BEGIN ${label}-----\n${lines.join("\n")}\n-----END ${label}-----\n`;
}

function openssh(key: JsonWebKey): string {
  const check = opCrypto.getRandomValues(new Uint8Array(4));
  const material = key.kty === "RSA"
    ? concat(sshString("ssh-rsa"), ...[key.n!, key.e!, key.d!, key.qi!, key.p!, key.q!].map(value => sshString(integer(value))))
    : concat(sshString("ssh-ed25519"), sshString(decode(key.x!)), sshString(concat(decode(key.d!), decode(key.x!))));
  const privateBlock = concat(check, check, material, sshString(""));
  const padding = Uint8Array.from({ length: (8 - privateBlock.length % 8) % 8 }, (_, index) => index + 1);
  return pem("OPENSSH PRIVATE KEY", concat(new TextEncoder().encode("openssh-key-v1\0"), sshString("none"), sshString("none"), sshString(""), uint32(1), sshString(publicBlob(key)), sshString(concat(privateBlock, padding))));
}

class SshReader {
  offset = 0;
  constructor(readonly bytes: Uint8Array) {}
  take(length: number): Uint8Array<ArrayBuffer> {
    if (length > this.bytes.length - this.offset) throw new Error("Invalid SSH private key");
    const result = this.bytes.slice(this.offset, this.offset + length);
    this.offset += length;
    return result;
  }
  uint32(): number {
    return new DataView(this.take(4).buffer).getUint32(0);
  }
  string(): Uint8Array<ArrayBuffer> {
    return this.take(this.uint32());
  }
}

function equal(left: Uint8Array, right: Uint8Array): boolean {
  return left.length === right.length && left.every((byte, index) => byte === right[index]);
}

function der(tag: number, bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const length = bytes.length < 128 ? [bytes.length] : bytes.length < 256 ? [0x81, bytes.length] : [0x82, bytes.length >>> 8, bytes.length & 255];
  return concat(new Uint8Array([tag, ...length]), bytes);
}

function rsaPkcs8(pkcs1: Uint8Array): Uint8Array<ArrayBuffer> {
  // PrivateKeyInfo: version 0, rsaEncryption OID + NULL, privateKey OCTET STRING.
  return der(0x30, concat(new Uint8Array([2, 1, 0, 0x30, 13, 6, 9, 42, 134, 72, 134, 247, 13, 1, 1, 1, 5, 0]), der(4, pkcs1)));
}

function edPkcs8(seed: Uint8Array): Uint8Array<ArrayBuffer> {
  return concat(new Uint8Array([0x30, 46, 2, 1, 0, 0x30, 5, 6, 3, 43, 101, 112, 4, 34, 4, 32]), seed);
}

const rsaAlgorithm = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };

async function parseOpenSsh(bytes: Uint8Array): Promise<CryptoKey> {
  const reader = new SshReader(bytes);
  if (!equal(reader.take(15), new TextEncoder().encode("openssh-key-v1\0"))) throw new Error("Invalid SSH private key");
  const decoder = new TextDecoder();
  if (decoder.decode(reader.string()) !== "none" || decoder.decode(reader.string()) !== "none" || reader.string().length) throw new Error("Encrypted SSH private keys are not supported");
  if (reader.uint32() !== 1) throw new Error("Expected one SSH private key");
  const publicKey = reader.string();
  const block = reader.string();
  if (reader.offset !== bytes.length || block.length % 8 !== 0) throw new Error("Invalid SSH private key");
  const secret = new SshReader(block);
  if (secret.uint32() !== secret.uint32()) throw new Error("Invalid SSH private key check");
  const type = decoder.decode(secret.string());
  let key: CryptoKey;
  if (type === "ssh-ed25519") {
    const publicPart = secret.string();
    const pair = secret.string();
    if (publicPart.length !== 32 || pair.length !== 64 || !equal(pair.subarray(32), publicPart)) throw new Error("Invalid Ed25519 private key");
    key = await opCrypto.subtle.importKey("pkcs8", edPkcs8(pair.subarray(0, 32)), "Ed25519", true, ["sign"]);
    const exported = await opCrypto.subtle.exportKey("jwk", key);
    if (!equal(decode(exported.x!), publicPart)) throw new Error("Invalid Ed25519 public key");
  } else if (type === "ssh-rsa") {
    const jwk: JsonWebKey = { kty: "RSA" };
    for (const name of ["n", "e", "d", "qi", "p", "q"] as const) {
      let value = secret.string();
      if (!value.length || value[0]! & 128) throw new Error("Invalid RSA private key");
      if (value[0] === 0) value = value.slice(1);
      if (!value.length || value[0] === 0) throw new Error("Invalid RSA private key");
      jwk[name] = base64(value).split("+").join("-").split("/").join("_").split("=")[0]!;
    }
    const number = (value: string) => decode(value).reduce((result, byte) => (result << 8n) | BigInt(byte), 0n);
    for (const [field, prime] of [["dp", "p"], ["dq", "q"]] as const) {
      const divisor = number(jwk[prime]!);
      if (divisor <= 1n) throw new Error("Invalid RSA private key");
      let value = number(jwk.d!) % (divisor - 1n);
      const octets: number[] = [];
      do { octets.unshift(Number(value & 255n)); value >>= 8n; } while (value);
      jwk[field] = base64(new Uint8Array(octets)).split("+").join("-").split("/").join("_").split("=")[0]!;
    }
    key = await opCrypto.subtle.importKey("jwk", jwk, rsaAlgorithm, true, ["sign"]);
  } else throw new Error("Unsupported SSH key type");
  secret.string(); // OpenSSH comment does not change key identity.
  const padding = secret.take(block.length - secret.offset);
  if (padding.length > 7 || padding.some((byte, index) => byte !== index + 1)) throw new Error("Invalid SSH private key padding");
  if (!equal(publicKey, publicBlob(await opCrypto.subtle.exportKey("jwk", key)))) throw new Error("SSH public and private keys do not match");
  return key;
}

function readDer(reader: SshReader, tag: number): Uint8Array<ArrayBuffer> {
  if (reader.take(1)[0] !== tag) throw new Error("Invalid PKCS#8 private key");
  let length = reader.take(1)[0]!;
  if (length & 128) {
    const count = length & 127;
    if (count < 1 || count > 2) throw new Error("Invalid PKCS#8 private key length");
    length = reader.take(count).reduce((value, byte) => value * 256 + byte, 0);
  }
  return reader.take(length);
}

async function parsePrivateKey(source: string): Promise<CryptoKey> {
  // RSA-4096 and Ed25519 encodings are much smaller; bound parsing and integer work.
  if (source.length > 32768) throw new Error("SSH private key is too large");
  const lines = source.trim().split("\n").map(line => line.trim());
  const header = lines.shift();
  const footer = lines.pop();
  const label = ["OPENSSH PRIVATE KEY", "RSA PRIVATE KEY", "PRIVATE KEY"].find(label => header === `-----BEGIN ${label}-----` && footer === `-----END ${label}-----`);
  if (!label) throw new Error("Unsupported SSH private key encoding");
  const bytes = decode(lines.join(""));
  if (label === "OPENSSH PRIVATE KEY") return parseOpenSsh(bytes);
  if (label === "RSA PRIVATE KEY") return opCrypto.subtle.importKey("pkcs8", rsaPkcs8(bytes), rsaAlgorithm, true, ["sign"]);
  // Some Web Crypto runtimes accept a mismatched import algorithm and fail only
  // on export. Select the declared PKCS#8 algorithm instead of probing imports.
  const contents = new SshReader(readDer(new SshReader(bytes), 0x30));
  readDer(contents, 2);
  const algorithm = new SshReader(readDer(contents, 0x30));
  const oid = readDer(algorithm, 6);
  if (equal(oid, new Uint8Array([43, 101, 112]))) return opCrypto.subtle.importKey("pkcs8", bytes, "Ed25519", true, ["sign"]);
  if (equal(oid, new Uint8Array([42, 134, 72, 134, 247, 13, 1, 1, 1]))) return opCrypto.subtle.importKey("pkcs8", bytes, rsaAlgorithm, true, ["sign"]);
  throw new Error("Unsupported SSH key type");
}

export const defaultSsh: NonNullable<OpObjectBackendOptions["ssh"]> = {
  async generate(type) {
    const algorithm = type === "ed25519" ? "Ed25519" : { ...rsaAlgorithm, modulusLength: type === "rsa" ? 4096 : Number(type.slice(3)), publicExponent: new Uint8Array([1, 0, 1]) };
    const pair = await opCrypto.subtle.generateKey(algorithm, true, ["sign", "verify"]) as CryptoKeyPair;
    const key = await opCrypto.subtle.exportKey("jwk", pair.privateKey);
    const blob = publicBlob(key);
    const fingerprint = base64(new Uint8Array(await opCrypto.subtle.digest("SHA-256", blob))).split("=")[0]!;
    return { category: "SSH_KEY", fields: [
      { id: "private_key", label: "private key", type: "SSHKEY", value: openssh(key) },
      { id: "public_key", label: "public key", type: "STRING", value: `${type === "ed25519" ? "ssh-ed25519" : "ssh-rsa"} ${base64(blob)}` },
      { id: "fingerprint", label: "fingerprint", type: "STRING", value: `SHA256:${fingerprint}` }
    ] };
  },
  async transform(source, format) {
    const key = await parsePrivateKey(source);
    if (format === "pkcs8") return pem("PRIVATE KEY", new Uint8Array(await opCrypto.subtle.exportKey("pkcs8", key)));
    const jwk = await opCrypto.subtle.exportKey("jwk", key);
    if (format === "openssh") return openssh(jwk);
    if (jwk.kty !== "RSA") throw new Error("PKCS#1 requires an RSA private key");
    return pem("RSA PRIVATE KEY", der(0x30, concat(new Uint8Array([2, 1, 0]), ...[jwk.n!, jwk.e!, jwk.d!, jwk.p!, jwk.q!, jwk.dp!, jwk.dq!, jwk.qi!].map(value => der(2, integer(value))))));
  }
};
