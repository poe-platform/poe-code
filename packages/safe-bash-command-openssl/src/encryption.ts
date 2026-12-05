import { encodeBase64 } from "safe-bash-byte-codec-engine";
import { sha256 } from "safe-bash-checksum-engine/sha256";
import { RustHash } from "safe-bash-checksum-engine";
import { RustAes } from "safe-bash-checksum-engine/aes";
import { concatBytes } from "@noble/hashes/utils.js";
import { PublicDiagnostic } from "safe-bash-contracts/diagnostics";
import { yieldTurn } from "safe-bash-contracts/yield";
import { Arguments, Io, text, unbase64, unhex, utf8 } from "./io.js";

export const cipherFlags = ["-aes-128-cbc", "-aes-256-cbc", "-aes-256-ctr"];

export async function encrypt(args: readonly string[], io: Io, maxIterations: number, maxPasswordBytes: number): Promise<void> {
  const a = new Arguments(args, `${cipherFlags.join(" ")} -d -e -a -base64 -A -salt -nosalt -pbkdf2`, "-k -pass -K -iv -S -iter -in -out");
  if (a.positional.length) throw new PublicDiagnostic("unexpected enc argument");
  const ciphers = cipherFlags.filter(c => a.has(c));
  const encoded = a.has("-a") || a.has("-base64");
  if (!ciphers.length && encoded) {
    const input = await io.read(a.get("-in"));
    await io.write(a.has("-d") ? unbase64(text.decode(input)) : encodeBase64(input, a.has("-A") ? 0 : 64) + (a.has("-A") || !input.length ? "" : "\n"), a.get("-out"));
    return;
  }
  if (ciphers.length !== 1) throw new PublicDiagnostic("select one supported AES cipher");
  const keyLength = ciphers[0] === "-aes-128-cbc" ? 16 : 32;
  const cipher = ciphers[0] === "-aes-256-ctr" ? "AES-CTR" : "AES-CBC";
  const decrypt = a.has("-d");
  const iterations = a.integer("-iter", 10000, maxIterations);
  let password: string | undefined;
  if (a.has("-pass")) password = await io.password(a.get("-pass"));
  else if (a.has("-k")) password = a.get("-k");
  if (password !== undefined && utf8.encode(password).length > maxPasswordBytes) throw new PublicDiagnostic("password exceeds maximum password size");
  let input = await io.read(a.get("-in"));
  if (decrypt && encoded) input = unbase64(text.decode(input));
  const salted = !a.has("-nosalt") && !a.has("-K");
  let salt = new Uint8Array();
  if (salted) {
    if (a.has("-S")) {
      salt = unhex(a.get("-S"));
      if (salt.length !== 8) throw new PublicDiagnostic("salt must contain 8 bytes");
    } else if (decrypt) {
      if (input.length < 16 || text.decode(input.subarray(0, 8)) !== "Salted__") throw new PublicDiagnostic("bad magic number in encrypted input");
      salt = input.slice(8, 16);
      input = input.slice(16);
    } else salt = globalThis.crypto.getRandomValues(new Uint8Array(8));
  }
  let key: Uint8Array<ArrayBuffer>;
  let iv: Uint8Array<ArrayBuffer>;
  if (a.has("-K")) {
    key = unhex(a.get("-K"));
    iv = unhex(a.get("-iv"));
  } else {
    if (password === undefined) throw new PublicDiagnostic("password required: use -k or -pass");
    let derived: Uint8Array<ArrayBuffer> | undefined;
    try {
      if (a.has("-pbkdf2") || a.has("-iter")) {
        const encoded = utf8.encode(password);
        try { derived = await RustHash.pbkdf2Async("sha256", encoded, salt, iterations, keyLength + 16, io.context.signal); }
        finally { encoded.fill(0); }
      } else {
        // OpenSSL 1.1+ EVP_BytesToKey defaults to SHA-256.
        const blocks: Uint8Array[] = [];
        let previous: Uint8Array = new Uint8Array();
        for (let size = 0; size < keyLength + 16; size += 32) {
          previous = sha256(concatBytes(previous, utf8.encode(password), salt));
          blocks.push(previous);
        }
        derived = new Uint8Array(concatBytes(...blocks));
      }
      key = derived.slice(0, keyLength);
      iv = a.has("-iv") ? unhex(a.get("-iv")) : derived.slice(keyLength, keyLength + 16);
    } finally { derived?.fill(0); }
  }
  let aes: RustAes | undefined, transformed: Uint8Array | undefined;
  try {
    if (key.length !== keyLength || iv.length !== 16) throw new PublicDiagnostic(`key must contain ${keyLength} bytes and IV 16 bytes`);
    io.context.signal.throwIfAborted();
    aes = new RustAes(key);
    const ctr = cipher === "AES-CTR", padding = ctr || decrypt ? 0 : 16 - input.length % 16;
    transformed = new Uint8Array(input.length + padding);
    let written = 0;
    for (let offset = 0; offset < input.length || offset === 0; offset += 65536) {
      io.context.signal.throwIfAborted();
      const chunk = input.subarray(offset, offset + 65536), last = offset + chunk.length === input.length;
      const bytes = ctr ? aes.xorCtr(chunk, iv) : decrypt ? aes.decryptCbc(chunk, iv, last) : aes.encryptCbc(chunk, iv, last);
      try {
        transformed.set(bytes, written); written += bytes.length;
        if (!ctr && !last) iv.set(decrypt ? chunk.subarray(chunk.length - 16) : bytes.subarray(bytes.length - 16));
      } finally { bytes.fill(0); }
      await yieldTurn(io.context.signal);
    }
    let result: Uint8Array = transformed.subarray(0, written);
    if (!decrypt && salted && !a.has("-S")) result = concatBytes(utf8.encode("Salted__"), salt, result);
    await io.write(!decrypt && encoded ? encodeBase64(result, a.has("-A") ? 0 : 64) + (a.has("-A") ? "" : "\n") : result, a.get("-out"));
  } finally { aes?.destroy(); key.fill(0); iv.fill(0); transformed?.fill(0); }
}
