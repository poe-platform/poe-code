import {hmac} from "safe-bash-checksum-engine";
import {concatBytes} from "@noble/hashes/utils.js";
import {writeText} from "safe-bash-contracts";
import {PublicDiagnostic} from "safe-bash-contracts/diagnostics";
import {yieldTurn} from "safe-bash-contracts/yield";
import {Arguments, der, hex, Io, unhex, utf8} from "./io.js";
import {importKey, publicPart} from "./keys.js";
import {RustSigningKey} from "./signatures.js";

function controlOptions(a: Arguments, flag: string, maxBytes: number): string[] {
  const controls = a.values.get(flag) ?? [];
  if (controls.reduce((total, value) => total + utf8.encode(value).length, 0) > maxBytes) throw new PublicDiagnostic("public-key options exceed maximum buffered size");
  if (controls.some(value => !value.includes(":") || value.includes("\n") || value.includes("\r") || value.startsWith("rawin:"))) {
    throw new PublicDiagnostic("invalid public-key option");
  }
  return [...controls];
}

export async function signatureOperation(a: Arguments, io: Io, pkeyutl: boolean, hash: string): Promise<number> {
  const sign = pkeyutl ? !a.has("-verify") : a.has("-sign");
  const controls = controlOptions(a, pkeyutl ? "-pkeyopt" : "-sigopt", io.maxBytes);
  if (!pkeyutl || a.has("-rawin")) controls.unshift(`digest:${hash}`, "rawin:1");
  const format = a.get("-keyform", "PEM");
  const keyFile = pkeyutl ? a.get("-inkey") : a.get("-sign") || a.get("-verify") || a.get("-prverify");
  const signatureFile = a.get(pkeyutl ? "-sigfile" : "-signature");
  if (!keyFile || (!sign && !signatureFile)) throw new PublicDiagnostic("sign/verify requires a key and verification requires a signature");
  const publicKey = pkeyutl ? a.has("-pubin") : a.has("-verify");
  let key: RustSigningKey | undefined;
  let webCryptoKey: CryptoKey | undefined;
  let closed = false;
  const close = (): void => {
    if (closed) return;
    closed = true;
    key?.close();
  };
  const checkOpen = (): void => {
    io.context.signal.throwIfAborted();
    if (closed) throw new PublicDiagnostic("signing operation is closed");
  };
  io.context.registerCleanup?.(close);
  try {
    checkOpen();
    const encoded = await io.read(keyFile);
    checkOpen();
    try { key = new RustSigningKey(der(encoded, format), publicKey); }
    catch (error) {
      if (!(error instanceof Error) || error.message !== "could not read a supported key") throw error;
      // Retain portable inputs outside the native parser's supported encodings.
      const imported = await importKey(encoded, format, publicKey, hash === "none" ? "SHA-256" : hash === "md5" ? "MD5" : `SHA-${hash.slice(3)}`);
      checkOpen();
      if (imported.algorithm.name === "ECDSA") {
        // DER export preserves explicit parameters. A JWK round trip uses the
        // validated named curve so all EC signing and verification stay in Rust.
        const jwk = await crypto.subtle.exportKey("jwk", imported);
        checkOpen();
        const canonical = await crypto.subtle.importKey("jwk", jwk, imported.algorithm, true, imported.usages);
        checkOpen();
        const bytes = new Uint8Array(await crypto.subtle.exportKey(publicKey ? "spki" : "pkcs8", canonical));
        try { checkOpen(); key = new RustSigningKey(bytes, publicKey); }
        finally { bytes.fill(0); }
      } else {
        if (imported.algorithm.name !== "RSASSA-PKCS1-v1_5") throw error;
        if (hash === "none") throw new PublicDiagnostic("prehashed signing is unsupported for this RSA key");
        if (a.has(pkeyutl ? "-pkeyopt" : "-sigopt") || pkeyutl && !a.has("-rawin")) throw new PublicDiagnostic("key encoding does not support these public-key controls");
        webCryptoKey = !sign && imported.type === "private" ? await publicPart(imported) : imported;
        checkOpen();
      }
    }
    const input = await io.read(pkeyutl ? a.get("-in") : a.positional[0]);
    checkOpen();
    if (hash === "none" && !controls.includes("rsa_padding_mode:none") && input.length > 64) throw new PublicDiagnostic("input data looks too long to be a hash");
    if (sign) {
      const signature = key ? key.operation("sign", input, controls) as Uint8Array
        : new Uint8Array(await crypto.subtle.sign(webCryptoKey!.algorithm, webCryptoKey!, input));
      checkOpen();
      if (pkeyutl) await output(signature, a, io);
      else await io.write(a.has("-hex") ? `${hex(signature)}\n` : signature, a.get("-out"));
      return 0;
    }
    const signature = await io.read(signatureFile);
    checkOpen();
    const valid = key ? key.operation("verify", input, controls, signature) as boolean
      : await crypto.subtle.verify(webCryptoKey!.algorithm, webCryptoKey!, signature, input);
    checkOpen();
    if (pkeyutl && !valid) await writeText(io.context.stderr, "Signature Verification Failure\n");
    else await io.write(pkeyutl ? "Signature Verified Successfully\n" : valid ? "Verified OK\n" : "Verification Failure\n", a.get("-out"));
    return valid ? 0 : 1;
  } finally { close(); }
}


async function deriveKdf(a: Arguments, io: Io, maxIterations: number): Promise<Uint8Array> {
  const length = a.integer("-kdflen", 0, Math.min(io.maxBytes, 0x7fffffff));
  const name = a.get("-kdf").toUpperCase();
  if (name !== "HKDF" && name !== "TLS1-PRF") throw new PublicDiagnostic("unsupported KDF");
  let requestedDigest = "", mode = "EXTRACT_AND_EXPAND", key = new Uint8Array(), salt = new Uint8Array(), info = new Uint8Array();
  let buffered = 0;
  for (const option of controlOptions(a, "-pkeyopt", io.maxBytes)) {
    const colon = option.indexOf(":"), control = option.slice(0, colon), value = option.slice(colon + 1);
    if (control === "md" || control === "digest") {requestedDigest = value.toLowerCase(); continue;}
    if (control === "mode" && name === "HKDF") {mode = value.toUpperCase(); continue;}
    const field = control.startsWith("hex") ? control.slice(3) : control;
    if (!(name === "HKDF" ? ["key", "salt", "info"] : ["secret", "seed"]).includes(field)) throw new PublicDiagnostic(`unsupported KDF control: ${control}`);
    const size = control.startsWith("hex") ? value.length / 2 : utf8.encode(value).length;
    buffered += size;
    if (buffered > io.maxBytes) throw new PublicDiagnostic("KDF inputs exceed maximum buffered size");
    const bytes = control.startsWith("hex") ? unhex(value) : utf8.encode(value);
    if (field === "key" || field === "secret") {key.fill(0); key = bytes;}
    else if (field === "salt") {salt.fill(0); salt = bytes;}
    else info = concatBytes(info, bytes);
  }
  if (!["md5", "sha1", "sha256", "sha384", "sha512", ...(name === "TLS1-PRF" ? ["md5-sha1"] : [])].includes(requestedDigest)) throw new PublicDiagnostic("KDF requires a supported digest");
  const digest = requestedDigest as Parameters<typeof hmac>[0] | "md5-sha1";
  const size = digest === "md5-sha1" ? 16 : hmac(digest, new Uint8Array(), new Uint8Array()).length;
  const blocks = Math.ceil(length / size);
  if (blocks > maxIterations || name === "HKDF" && blocks > 255) throw new PublicDiagnostic("KDF output exceeds work limit");
  try {
    if (name === "HKDF" && digest !== "md5-sha1") {
      if (!["EXTRACT_AND_EXPAND", "EXTRACT_ONLY", "EXPAND_ONLY"].includes(mode)) throw new PublicDiagnostic("unsupported HKDF mode");
      const prk = mode === "EXPAND_ONLY" ? key.slice() : hmac(digest, salt, key);
      try {
        if (mode === "EXTRACT_ONLY") {
          if (length !== size) throw new PublicDiagnostic("HKDF extract length must equal digest size");
          return prk.slice();
        }
        const result = new Uint8Array(length);
        let previous = new Uint8Array();
        for (let offset = 0, counter = 1; offset < length; offset += size, counter++) {
          const block = hmac(digest, prk, concatBytes(previous, info, new Uint8Array([counter])));
          previous.fill(0); previous = block;
          result.set(block.subarray(0, Math.min(size, length - offset)), offset);
          await yieldTurn(io.context.signal);
        }
        previous.fill(0);
        return result;
      } finally {prk.fill(0);}
    }
    const result = new Uint8Array(length);
    const algorithms = digest === "md5-sha1" ? ["md5", "sha1"] as const : [digest];
    for (const algorithm of algorithms) {
      const secret = digest === "md5-sha1" ? algorithm === "md5" ? key.subarray(0, Math.ceil(key.length / 2)) : key.subarray(Math.floor(key.length / 2)) : key;
      let previous = hmac(algorithm, secret, info);
      for (let offset = 0; offset < length;) {
        const block = hmac(algorithm, secret, concatBytes(previous, info));
        for (const byte of block) {if (offset === length) break; result[offset++]! ^= byte;}
        const next = hmac(algorithm, secret, previous);
        previous.fill(0); previous = next; block.fill(0);
        await yieldTurn(io.context.signal);
      }
      previous.fill(0);
    }
    return result;
  } finally {key.fill(0); salt.fill(0); info.fill(0);}
}

export async function publicKeyOperation(args: readonly string[], io: Io, maxIterations: number): Promise<number> {
  const a = new Arguments(args, "-sign -verify -encrypt -decrypt -verifyrecover -derive -rawin -pubin -hexdump", "-inkey -in -out -sigfile -digest -keyform -peerkey -peerform -pkeyopt -kdf -kdflen");
  if (a.positional.length) throw new PublicDiagnostic("unexpected pkeyutl argument");
  const operations = ["sign", "verify", "encrypt", "decrypt", "verifyrecover", "derive"] as const;
  const selected = operations.filter(name => a.has(`-${name}`));
  if (selected.length > 1 || a.has("-kdf") && selected.some(name => name !== "derive")) throw new PublicDiagnostic("choose at most one of -sign/-verify/-encrypt/-decrypt/-verifyrecover/-derive");
  const operation = selected[0] ?? "sign";
  if (a.has("-digest") && !a.has("-rawin")) throw new PublicDiagnostic("-digest can only be used with -rawin");
  if (a.has("-rawin") && operation !== "sign" && operation !== "verify") throw new PublicDiagnostic("-rawin requires sign or verify");
  if (a.has("-kdf")) {
    if (a.has("-inkey") || a.has("-peerkey") || a.has("-in")) throw new PublicDiagnostic("KDF inputs must use -pkeyopt");
    await output(await deriveKdf(a, io, maxIterations), a, io);
    return 0;
  }
  if (!a.has("-inkey")) throw new PublicDiagnostic("pkeyutl requires -inkey");
  if (operation === "sign" || operation === "verify") {
    if (!selected.length) a.values.set("-sign", [""]);
    const digest = a.has("-rawin") ? a.get("-digest", "sha256").toLowerCase() : "none";
    if (!["none", "md5", "sha1", "sha256", "sha384", "sha512"].includes(digest)) throw new PublicDiagnostic("unsupported signing digest");
    return signatureOperation(a, io, true, digest);
  }
  const controls = controlOptions(a, "-pkeyopt", io.maxBytes);
  if (operation === "derive" && !a.has("-peerkey")) throw new PublicDiagnostic("derive requires -peerkey");
  if (a.has("-pubin") && (operation === "decrypt" || operation === "derive")) throw new PublicDiagnostic("operation requires a private key");
  let key: RustSigningKey | undefined, encoded: Uint8Array | undefined;
  let closed = false;
  const close = (): void => {closed = true; key?.close();};
  const checkOpen = (): void => {
    io.context.signal.throwIfAborted();
    if (closed) throw new PublicDiagnostic("public-key operation is closed");
  };
  io.context.registerCleanup?.(close);
  try {
    encoded = await io.read(a.get("-inkey"));
    checkOpen();
    key = new RustSigningKey(der(encoded, a.get("-keyform", "PEM")), a.has("-pubin"));
    const input = operation === "derive" ? der(await io.read(a.get("-peerkey")), a.get("-peerform", "PEM")) : await io.read(a.get("-in"));
    checkOpen();
    const result = key.operation(operation, input, controls) as Uint8Array;
    await output(result, a, io);
    return 0;
  } finally {close(); encoded?.fill(0);}
}

async function output(bytes: Uint8Array, a: Arguments, io: Io): Promise<void> {
  try {
    if (!a.has("-hexdump")) {await io.write(bytes, a.get("-out")); return;}
    const lines: string[] = [];
    for (let i = 0; i < bytes.length; i += 16) {
      const block = bytes.subarray(i, i + 16);
      const left = Array.from(block, byte => byte.toString(16).padStart(2, "0")).map((value, index) => value + (index === 7 ? "-" : " ")).join("").trimEnd();
      const right = Array.from(block, byte => byte >= 32 && byte <= 126 ? String.fromCharCode(byte) : ".").join("");
      lines.push(`${i.toString(16).padStart(4, "0")} - ${left.padEnd(48)}  ${right}\n`);
    }
    await io.write(lines.join(""), a.get("-out"));
  } finally {bytes.fill(0);}
}
