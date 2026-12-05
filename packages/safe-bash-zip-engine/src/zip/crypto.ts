import { readBytes,type ByteSource } from "safe-bash-contracts";
import { PublicDiagnostic } from "safe-bash-contracts/diagnostics";
import { yieldTurn } from "safe-bash-contracts/yield";
import { fail,type ZipHost } from "safe-bash-io-engine/commands/archive/internal";
import type { ZipAes } from "./aes.js";
import { RustZipCrypto } from "safe-bash-checksum-engine/zip-crypto";

/** Fixed capability diagnostics may be shown without credential-text filtering. */
export class ZipHostFailure extends PublicDiagnostic {
  constructor(readonly code: "no-echo" | "entropy" | "entropy-failed" | "entropy-bytes" | "prompt-failed" | "prompt-eof" | "password-bytes" | "password-empty" | "password-confirm") {
    super({
      "no-echo": "ZIP no-echo password capability is unavailable",
      entropy: "ZIP entropy capability is unavailable",
      "entropy-failed": "ZIP entropy capability failed",
      "entropy-bytes": "ZIP entropy capability must return 11 bytes",
      "prompt-failed": "ZIP password capability failed",
      "prompt-eof": "ZIP EOF while reading password",
      "password-bytes": "ZIP invalid password bytes",
      "password-empty": "zero length password not allowed",
      "password-confirm": "password verification failed",
    }[code]);
  }
}

export interface ZipEncryption {
  readonly aes?: ZipAes;
  readonly password: Uint8Array;
  readonly entropy: NonNullable<ZipHost["entropy"]>;
}

export async function* encryptZipPayload(source: ByteSource, encryption: ZipEncryption, verifier: number, signal: AbortSignal): ByteSource {
  signal.throwIfAborted();
  const password = new Uint8Array(encryption.password);
  let random: Uint8Array;
  try { random = await encryption.entropy(11, signal); }
  catch (error) {
    signal.throwIfAborted();
    throw new ZipHostFailure(error instanceof ZipHostFailure && error.code === "entropy" ? "entropy" : "entropy-failed");
  }
  signal.throwIfAborted();
  if (!(random instanceof Uint8Array) || random.length !== 11) throw new ZipHostFailure("entropy-bytes");
  const header = new Uint8Array(12);
  header.set(random);
  header[11] = verifier;
  yield* zipCrypto((async function* () { yield header; yield* readBytes(source, signal); })(), password, false, signal);
}

export async function* decryptZipPayload(source: ByteSource, password: Uint8Array, verifier: number, signal: AbortSignal): ByteSource {
  let header = 0;
  for await (const chunk of zipCrypto(source, new Uint8Array(password), true, signal)) {
    let offset = 0;
    while (header < 12 && offset < chunk.length) {
      if (header === 11 && chunk[offset] !== verifier) fail("ZIP incorrect password");
      header++; offset++;
    }
    if (offset < chunk.length) yield chunk.subarray(offset);
  }
  if (header !== 12) fail("ZIP truncated encryption header");
}

export async function readZipPassword(host: ZipHost | undefined, maxBytes: number, signal: AbortSignal, confirm: boolean): Promise<Uint8Array> {
  if (!host?.password) throw new ZipHostFailure("no-echo");
  const read = async (prompt: string): Promise<Uint8Array> => {
    signal.throwIfAborted();
    let bytes: Uint8Array | undefined;
    try { bytes = await host.password!({ prompt, maxBytes, signal }); }
    catch { signal.throwIfAborted(); throw new ZipHostFailure("prompt-failed"); }
    signal.throwIfAborted();
    if (!bytes) throw new ZipHostFailure("prompt-eof");
    if (!(bytes instanceof Uint8Array) || bytes.length > maxBytes || bytes.includes(0)) throw new ZipHostFailure("password-bytes");
    return new Uint8Array(bytes);
  };
  const password = await read("Enter password: ");
  if (confirm) {
    if (!password.length) throw new ZipHostFailure("password-empty");
    const repeated = await read("Verify password: ");
    if (password.length !== repeated.length || password.some((byte, index) => byte !== repeated[index])) throw new ZipHostFailure("password-confirm");
  }
  return password;
}

/** Traditional PKZIP byte transformation; callers own header/password checks. */
export async function* zipCrypto(source: ByteSource, password: Uint8Array, decode: boolean, signal: AbortSignal): AsyncGenerator<Uint8Array> {
  signal.throwIfAborted();
  const cipher = new RustZipCrypto();
  try {
    for (let offset = 0; offset < password.length; offset += 65536) {
      cipher.updateKey(password.subarray(offset, offset + 65536));
      if (offset + 65536 <= password.length) await yieldTurn(signal);
    }
    for await (const bytes of readBytes(source, signal)) {
      for (let offset = 0; offset < bytes.length; offset += 65536) {
        signal.throwIfAborted();
        yield cipher.transform(bytes.subarray(offset, offset + 65536), decode);
        await yieldTurn(signal);
      }
    }
  } finally { cipher.destroy(); }
}
