import { encodeBase64 } from "safe-bash-byte-codec-engine";
import { createHasher, hmac } from "safe-bash-checksum-engine";
import { md5 } from "safe-bash-checksum-engine/md5";
import { sha256 } from "safe-bash-checksum-engine/sha256";
import { concatBytes } from "@noble/hashes/utils.js";
import { commandRuntimeIdentity, getCommandArguments, writeText, type CommandContext, type CommandDefinition, type VirtualShellPlugin } from "safe-bash-contracts";
import { PublicDiagnostic } from "safe-bash-contracts/diagnostics";
import { yieldTurn } from "safe-bash-contracts/yield";
import { Arguments, der, hex, Io, text, unbase64, utf8 } from "./io.js";
import { cipherFlags, encrypt } from "./encryption.js";
import { importKey, keys, publicPart } from "./keys.js";
import { RustSigningKey } from "./signatures.js";
import { certificates } from "./certificates.js";
import { formatCryptPassword } from "safe-bash-checksum-engine/crypt";

export interface OpensslLimits {
  readonly maxBufferedBytes: number;
  readonly maxIterations: number;
  readonly maxKeyBits: number;
  readonly maxPasswordBytes: number;
}
export interface OpensslCommandsOptions {
  readonly replace?: boolean;
  readonly limits?: Partial<OpensslLimits>;
  readonly maxBufferedBytes?: number;
}
export type OpensslOptions = OpensslCommandsOptions;
export function settings(options: OpensslCommandsOptions = {}): OpensslLimits {
  const limits = {
    maxBufferedBytes: options.limits?.maxBufferedBytes ?? options.maxBufferedBytes ?? 16 * 1024 * 1024,
    maxIterations: options.limits?.maxIterations ?? 1000000,
    maxKeyBits: options.limits?.maxKeyBits ?? 4096,
    maxPasswordBytes: options.limits?.maxPasswordBytes ?? 1024,
  };
  for (const [name, value] of Object.entries(limits)) {
    if (name === "maxBufferedBytes" && value === Infinity) continue;
    if (!Number.isSafeInteger(value) || value < 1) throw new RangeError(`Invalid openssl limit: ${name}`);
  }
  return Object.freeze(limits);
}
const hashes = {
  md5, sha256,
  sha1: /* @__PURE__ */ createHasher("sha1"),
  sha384: /* @__PURE__ */ createHasher("sha384"),
  sha512: /* @__PURE__ */ createHasher("sha512"),
};
type HashName = keyof typeof hashes;
const hashFlags = "-md5 -sha1 -sha256 -sha384 -sha512";

async function signatureOperation(a: Arguments, io: Io, pkeyutl: boolean, hash: string): Promise<number> {
  const sign = pkeyutl ? !a.has("-verify") : a.has("-sign");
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
    try { key = new RustSigningKey(der(encoded, "PEM"), publicKey); }
    catch (error) {
      if (!(error instanceof Error) || error.message !== "could not read a supported key") throw error;
      // Retain portable inputs outside the native parser's supported encodings.
      const imported = await importKey(encoded, "PEM", publicKey, hash === "none" ? "SHA-256" : hash === "md5" ? "MD5" : `SHA-${hash.slice(3)}`);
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
        webCryptoKey = !sign && imported.type === "private" ? await publicPart(imported) : imported;
        checkOpen();
      }
    }
    const input = await io.read(pkeyutl ? a.get("-in") : a.positional[0]);
    checkOpen();
    if (hash === "none" && input.length > 64) throw new PublicDiagnostic("input data looks too long to be a hash");
    if (sign) {
      const signature = key ? key.execute(input, hash)
        : new Uint8Array(await crypto.subtle.sign(webCryptoKey!.algorithm, webCryptoKey!, input));
      checkOpen();
      await io.write(a.has("-hex") ? `${hex(signature)}\n` : signature, a.get("-out"));
      return 0;
    }
    const signature = await io.read(signatureFile);
    checkOpen();
    const valid = key ? key.execute(input, hash, signature)
      : await crypto.subtle.verify(webCryptoKey!.algorithm, webCryptoKey!, signature, input);
    checkOpen();
    if (pkeyutl && !valid) await writeText(io.context.stderr, "Signature Verification Failure\n");
    else await io.write(pkeyutl ? "Signature Verified Successfully\n" : valid ? "Verified OK\n" : "Verification Failure\n", a.get("-out"));
    return valid ? 0 : 1;
  } finally { close(); }
}

async function digest(sub: string, args: readonly string[], io: Io): Promise<number> {
  const a = new Arguments(args, `${hashFlags} -binary -hex -r`, "-hmac -sign -verify -prverify -signature -out");
  let name: HashName = Object.hasOwn(hashes, sub) ? sub as HashName : "sha256";
  for (const option of a.values.keys()) if (Object.hasOwn(hashes, option.slice(1))) name = option.slice(1) as HashName;
  if (a.has("-sign") || a.has("-verify") || a.has("-prverify")) {
    if (a.positional.length > 1 || a.has("-sign") && (a.has("-verify") || a.has("-prverify"))) throw new PublicDiagnostic("sign/verify requires one input and one operation");
    return signatureOperation(a, io, false, name);
  }
  if (a.has("-signature")) throw new PublicDiagnostic("-signature requires -verify");
  const output: Uint8Array[] = [];
  let size = 0;
  for (const file of a.positional.length ? a.positional : [undefined]) {
    const input = await io.read(file);
    const result = a.has("-hmac") ? hmac(name, utf8.encode(a.get("-hmac")), input) : hashes[name](input);
    const label = name.startsWith("sha") && name !== "sha1" ? `SHA2-${name.slice(3)}` : name.toUpperCase();
    const rendered = a.has("-binary") && !a.has("-hex") ? result : utf8.encode(a.has("-r") ? `${hex(result)} *${file ?? "stdin"}\n` : `${file && a.has("-hmac") ? "HMAC-" : ""}${label}(${file ?? "stdin"})= ${hex(result)}\n`);
    size += rendered.length;
    if (size > io.maxBytes) throw new PublicDiagnostic("digest output exceeds buffered limit");
    output.push(rendered);
    await yieldTurn(io.context.signal);
  }
  await io.write(concatBytes(...output), a.get("-out"));
  return 0;
}

async function execute(context: CommandContext, limits: OpensslLimits): Promise<number> {
  context.signal.throwIfAborted();
  const [sub = "help", ...args] = getCommandArguments(context).args;
  const io = new Io(context, Math.min(limits.maxBufferedBytes, (context as { limits?: { maxInputBytes?: number } }).limits?.maxInputBytes ?? Infinity));
  if (["help", "--help", "-h"].includes(sub)) {
    await io.write("Usage: openssl <subcommand> [options]\nSubcommands: version, dgst, md5, sha1, sha256, sha384, sha512, rand, base64, enc, genpkey, genrsa, rsa, ecparam, ec, pkey, pkeyutl, req, x509, passwd\n");
  } else if (["version", "--version", "-v"].includes(sub)) {
    const a = new Arguments(args, "-a -v -b -o -f -p -d", "");
    if (a.positional.length) throw new PublicDiagnostic("unexpected version argument");
    const values = { "-v": "OpenSSL compatible safe-bash toolkit (Web Crypto)", "-b": "built on: portable JavaScript", "-o": "options: Web Crypto, in-memory VFS", "-f": "compiler: TypeScript", "-p": "platform: portable", "-d": "OPENSSLDIR: virtual filesystem" };
    await io.write(Object.entries(values).filter(([flag]) => !args.length && flag === "-v" || a.has("-a") || a.has(flag)).map(([, value]) => value).join("\n") + "\n");
  } else if (sub === "dgst" || Object.hasOwn(hashes, sub)) return digest(sub, args, io);
  else if (sub === "enc" || cipherFlags.includes(`-${sub}`)) await encrypt(sub === "enc" ? args : [`-${sub}`, ...args], io, limits.maxIterations, limits.maxPasswordBytes);
  else if (["genpkey", "genrsa", "rsa", "ecparam", "ec", "pkey"].includes(sub)) await keys(sub, args, io, limits.maxKeyBits);
  else if (sub === "req" || sub === "x509") return certificates(sub, args, io, limits.maxKeyBits);
  else if (sub === "rand") {
    const a = new Arguments(args, "-hex -base64", "-out");
    if (a.positional.length !== 1 || a.has("-hex") && a.has("-base64")) throw new PublicDiagnostic("rand requires a byte count and one output format");
    const count = Number(a.positional[0]);
    if (!Number.isSafeInteger(count) || count < 0 || count > io.maxBytes || Array.from(a.positional[0]!).some(c => !"0123456789".includes(c))) throw new PublicDiagnostic("invalid random byte count");
    const size = a.has("-hex") ? count * 2 + 1 : a.has("-base64") ? Math.ceil(count / 3) * 4 + Math.ceil(count / 48) : count;
    if (size > io.maxBytes) throw new PublicDiagnostic("random output exceeds buffered limit");
    const bytes = new Uint8Array(count);
    for (let i = 0; i < count; i += 65536) { crypto.getRandomValues(bytes.subarray(i, i + 65536)); await yieldTurn(context.signal); }
    await io.write(a.has("-hex") ? `${hex(bytes)}\n` : a.has("-base64") ? `${encodeBase64(bytes, 64)}\n` : bytes, a.get("-out"));
  } else if (sub === "base64") {
    const a = new Arguments(args, "-d -e -A -a -base64", "-in -out");
    if (a.positional.length) throw new PublicDiagnostic("unexpected base64 argument");
    const input = await io.read(a.get("-in"));
    await io.write(a.has("-d") ? unbase64(text.decode(input)) : encodeBase64(input, a.has("-A") ? 0 : 64) + (a.has("-A") || !input.length ? "" : "\n"), a.get("-out"));
  } else if (sub === "passwd") {
    const a = new Arguments(args, "-1 -5 -6 -apr1 -stdin", "-salt");
    const modes = ["-1", "-5", "-6", "-apr1"].filter(flag => a.has(flag));
    if (modes.length > 1) throw new PublicDiagnostic("choose one password hash format");
    const mode = (modes[0] ?? "-1").slice(1);
    const passwords = a.has("-stdin") ? text.decode(await io.read()).split("\n") : a.positional;
    if (a.has("-stdin") && passwords.at(-1) === "") passwords.pop();
    if (!passwords.length) throw new PublicDiagnostic("password required via argument or -stdin");
    for (let password of passwords) {
      if (password.endsWith("\r")) password = password.slice(0, -1);
      const encoded = utf8.encode(password);
      try {
        if (encoded.length > limits.maxPasswordBytes) throw new PublicDiagnostic("password exceeds maximum password size");
        const salt = a.has("-salt") ? a.get("-salt") : Array.from(crypto.getRandomValues(new Uint8Array(8)), n => "./0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"[n & 63]).join("");
        const hash = await formatCryptPassword(mode, encoded, utf8.encode(salt), limits.maxIterations, context);
        await io.write(concatBytes(hash, new Uint8Array([10])));
      } finally { encoded.fill(0); }
    }
  } else if (sub === "pkeyutl") {
    const a = new Arguments(args, "-sign -verify -rawin -pubin", "-inkey -in -out -sigfile -digest");
    if (!a.has("-inkey") || a.has("-sign") && a.has("-verify") || a.positional.length) throw new PublicDiagnostic("pkeyutl requires -inkey and at most one of -sign/-verify");
    if (a.has("-digest") && !a.has("-rawin")) throw new PublicDiagnostic("-digest can only be used with -rawin");
    const requestedHash = a.get("-digest", "sha256");
    if (!Object.hasOwn(hashes, requestedHash) || requestedHash === "md5") throw new PublicDiagnostic("unsupported signing digest");
    return signatureOperation(a, io, true, a.has("-rawin") ? requestedHash : "none");
  } else throw new PublicDiagnostic(`Invalid command '${sub}'; type "openssl help" for a list.`);
  return 0;
}

export function createOpensslCommand(options: OpensslCommandsOptions = {}): CommandDefinition {
  const limits = settings(options);
  return { name: "openssl", description: "Portable cryptographic and X.509 toolkit", runtimeIdentity: commandRuntimeIdentity,
    async execute(context) {
      try { return { exitCode: await execute(context, limits) }; }
      catch (error) {
        context.signal.throwIfAborted();
        await writeText(context.stderr, `openssl: ${error instanceof Error ? error.message : String(error)}\n`);
        return { exitCode: 1 };
      }
    },
  };
}
export function createOpensslCommands(options: OpensslCommandsOptions = {}): readonly CommandDefinition[] { return [createOpensslCommand(options)]; }
export function opensslCommands(options: OpensslCommandsOptions = {}): VirtualShellPlugin {
  const commands = createOpensslCommands(options);
  return { name: "openssl-commands", setup(host) {
    for (const command of commands) {
      if (!options.replace && host.commands.has(command.name)) throw new Error(`Command already registered: ${command.name}`);
      host.commands.register(command, { replace: options.replace ?? false });
    }
  } };
}
