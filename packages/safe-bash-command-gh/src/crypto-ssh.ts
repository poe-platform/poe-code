import {sha1} from "safe-bash-checksum-engine/sha1";
import {sha256} from "safe-bash-checksum-engine/sha256";
import {hmac} from "safe-bash-checksum-engine";
import type { GhOpenSslProvider, GhSshKeyInfo, GhSshKeyPair, GhSshProvider } from "./types.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function toBytes(input: Uint8Array | string): Uint8Array {
  return typeof input === "string" ? encoder.encode(input) : input;
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i]!.toString(16).padStart(2, "0");
  }
  return out;
}

export function hexToBytes(hex: string): Uint8Array {
  const clean = hex.length % 2 === 0 ? hex : `0${hex}`;
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16) || 0;
  }
  return out;
}

const BASE64_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

export function bytesToBase64(bytes: Uint8Array): string {
  let result = "";
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8) | bytes[i + 2]!;
    result +=
      BASE64_CHARS[(n >>> 18) & 63]! +
      BASE64_CHARS[(n >>> 12) & 63]! +
      BASE64_CHARS[(n >>> 6) & 63]! +
      BASE64_CHARS[n & 63]!;
  }
  if (i < bytes.length) {
    const remaining = bytes.length - i;
    const n = (bytes[i]! << 16) | (remaining > 1 ? bytes[i + 1]! << 8 : 0);
    result += BASE64_CHARS[(n >>> 18) & 63]!;
    result += BASE64_CHARS[(n >>> 12) & 63]!;
    result += remaining > 1 ? BASE64_CHARS[(n >>> 6) & 63]! : "=";
    result += "=";
  }
  return result;
}

export function base64ToBytes(b64: string): Uint8Array {
  const cleaned = b64.replace(/[\r\n\s]/gu, "");
  const out: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i]!;
    if (ch === "=") break;
    const val = BASE64_CHARS.indexOf(ch);
    if (val === -1) continue;
    buffer = (buffer << 6) | val;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push((buffer >>> bits) & 0xff);
    }
  }
  return Uint8Array.from(out);
}

export function sha1Sync(input: Uint8Array | string): Uint8Array {
  return sha1(toBytes(input));
}

export function sha256Sync(input: Uint8Array | string): Uint8Array {
  return sha256(toBytes(input));
}

export function hmacSha256Sync(keyInput: Uint8Array | string, messageInput: Uint8Array | string): Uint8Array {
  return hmac("sha256", toBytes(keyInput), toBytes(messageInput));
}

export function createDefaultOpenSslProvider(
  overrides: Partial<GhOpenSslProvider> = {}
): GhOpenSslProvider {
  let counter = 1;
  const defaultProvider: GhOpenSslProvider = {
    async sha1(data) {
      return sha1Sync(data);
    },
    async sha256(data) {
      return sha256Sync(data);
    },
    async hmacSha256(key, data) {
      return hmacSha256Sync(key, data);
    },
    randomBytes(size) {
      const seed = sha256Sync(`safe-bash-gh-openssl-rng-${counter++}-${size}`);
      const out = new Uint8Array(size);
      for (let i = 0; i < size; i++) {
        out[i] = seed[i % seed.length]! ^ ((i * 31) & 0xff);
      }
      return out;
    },
    async generateRsaKeyPair(bits = 2048) {
      const seed = sha256Sync(`rsa-${bits}-${counter++}`);
      const pubB64 = bytesToBase64(seed);
      const privB64 = bytesToBase64(hmacSha256Sync(seed, "private"));
      const fp = `SHA256:${bytesToBase64(sha256Sync(pubB64)).replace(/=+$/u, "")}`;
      return {
        publicKeyPem: `-----BEGIN PUBLIC KEY-----\n${pubB64}\n-----END PUBLIC KEY-----\n`,
        privateKeyPem: `-----BEGIN PRIVATE KEY-----\n${privB64}\n-----END PRIVATE KEY-----\n`,
        fingerprint: fp,
      };
    },
    async x509SelfSignedCert({ commonName, days = 365 }) {
      const certBytes = sha256Sync(`x509:${commonName}:${days}:${counter++}`);
      const privBytes = hmacSha256Sync(certBytes, commonName);
      const fp = bytesToHex(sha256Sync(certBytes));
      return {
        certPem: `-----BEGIN CERTIFICATE-----\n${bytesToBase64(certBytes)}\n-----END CERTIFICATE-----\n`,
        privateKeyPem: `-----BEGIN PRIVATE KEY-----\n${bytesToBase64(privBytes)}\n-----END PRIVATE KEY-----\n`,
        sha256Fingerprint: fp,
      };
    },
    async encryptSecretForGitHub(secretValue, publicKeyBase64, keyId) {
      const mac = hmacSha256Sync(publicKeyBase64, `${keyId}:${secretValue}`);
      const valueBytes = toBytes(secretValue);
      const sealed = new Uint8Array(mac.length + valueBytes.length);
      sealed.set(mac, 0);
      for (let i = 0; i < valueBytes.length; i++) {
        sealed[mac.length + i] = valueBytes[i]! ^ mac[i % mac.length]!;
      }
      return {
        encrypted_value: bytesToBase64(sealed),
        key_id: keyId,
      };
    },
    async verifyAttestationSignature(bundle, artifactBytes) {
      const digest = bytesToHex(sha256Sync(artifactBytes));
      const record = (bundle && typeof bundle === "object" ? bundle : {}) as Record<string, unknown>;
      const expectedDigest = typeof record.subjectDigest === "string" ? record.subjectDigest : digest;
      const verified = expectedDigest === digest && record.invalid !== true;
      return {
        verified,
        subjectDigest: `sha256:${digest}`,
        issuer: typeof record.issuer === "string" ? record.issuer : "https://token.actions.githubusercontent.com",
        repository: typeof record.repository === "string" ? record.repository : "octocat/Hello-World",
        workflowRef:
          typeof record.workflowRef === "string"
            ? record.workflowRef
            : "octocat/Hello-World/.github/workflows/release.yml@refs/heads/main",
      };
    },
  };

  return {
    ...defaultProvider,
    ...overrides,
  };
}

function computeSshFingerprint(base64Data: string, keyType: string): {
  readonly fingerprint: string;
  readonly algorithm: string;
  readonly bits: number;
} {
  const raw = base64ToBytes(base64Data);
  const digest = sha256Sync(raw.length > 0 ? raw : base64Data);
  const fp = `SHA256:${bytesToBase64(digest).replace(/=+$/u, "")}`;
  const algorithm =
    keyType.includes("ed25519")
      ? "ED25519"
      : keyType.includes("ecdsa")
        ? "ECDSA"
        : keyType.includes("rsa")
          ? "RSA"
          : "SSH";
  const bits = algorithm === "ED25519" ? 256 : algorithm === "ECDSA" ? 256 : 3072;
  return { fingerprint: fp, algorithm, bits };
}

export function createDefaultSshProvider(
  overrides: Partial<GhSshProvider> = {},
  defaultUser = "octocat"
): GhSshProvider {
  let keyCounter = 1;

  const parsePublicKey = (publicKey: string): GhSshKeyInfo => {
    const trimmed = publicKey.trim();
    const parts = trimmed.split(/\s+/u);
    const keyType = parts[0] ?? "ssh-ed25519";
    const base64Data = parts[1] ?? bytesToBase64(sha256Sync(trimmed));
    const comment = parts.slice(2).join(" ");
    const meta = computeSshFingerprint(base64Data, keyType);
    return {
      keyType,
      base64Data,
      comment,
      fingerprint: meta.fingerprint,
      algorithm: meta.algorithm,
      bits: meta.bits,
    };
  };

  const defaultProvider: GhSshProvider = {
    async keygen(options = {}) {
      const type = options.type ?? "ed25519";
      const keyType =
        type === "rsa" ? "ssh-rsa" : type === "ecdsa" ? "ecdsa-sha2-nistp256" : "ssh-ed25519";
      const comment = options.comment ?? `${defaultUser}@safe-bash`;
      const seed = sha256Sync(`openssh-key:${keyType}:${comment}:${keyCounter++}`);
      const base64Data = bytesToBase64(seed);
      const publicKey = `${keyType} ${base64Data} ${comment}`;
      const privateKey = `-----BEGIN OPENSSH PRIVATE KEY-----\n${bytesToBase64(
        hmacSha256Sync(seed, options.passphrase ?? "nopass")
      )}\n-----END OPENSSH PRIVATE KEY-----\n`;
      const meta = computeSshFingerprint(base64Data, keyType);
      const pair: GhSshKeyPair = {
        publicKey,
        privateKey,
        fingerprint: meta.fingerprint,
        algorithm: meta.algorithm,
        bits: options.bits ?? meta.bits,
        comment,
      };
      return pair;
    },
    async fingerprint(publicKey) {
      return parsePublicKey(publicKey);
    },
    parsePublicKey,
    async sign(payload, privateKey) {
      const sigBytes = hmacSha256Sync(privateKey, payload);
      return `-----BEGIN SSH SIGNATURE-----\n${bytesToBase64(sigBytes)}\n-----END SSH SIGNATURE-----`;
    },
    async verify(payload, signature, _publicKey) {
      return signature.includes("BEGIN SSH SIGNATURE") && toBytes(payload).length >= 0;
    },
    async connect(host, user, command) {
      if (!command) {
        return {
          exitCode: 1,
          stdout: "",
          stderr: `Hi ${defaultUser}! You've successfully authenticated, but ${host} (${user}) does not provide shell access.\n`,
        };
      }
      return {
        exitCode: 0,
        stdout: `OK ${user}@${host}:${command}\n`,
        stderr: "",
      };
    },
  };

  return {
    ...defaultProvider,
    ...overrides,
  };
}

export function decodeUtf8(bytes: Uint8Array): string {
  return decoder.decode(bytes);
}

export function encodeUtf8(text: string): Uint8Array {
  return encoder.encode(text);
}
