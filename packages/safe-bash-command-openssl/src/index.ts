import { encodeBase64 } from "safe-bash-byte-codec-engine";
import { concatBytes } from "@noble/hashes/utils.js";
import { commandRuntimeIdentity, getCommandArguments, writeText, type CommandContext, type CommandDefinition, type VirtualShellPlugin } from "safe-bash-contracts";
import { PublicDiagnostic } from "safe-bash-contracts/diagnostics";
import { yieldTurn } from "safe-bash-contracts/yield";
import { Arguments, HelpRequested, hex, Io, text, utf8 } from "./io.js";
import { unbase64 } from "./signatures.js";
import { cipherFlags, encrypt } from "./encryption.js";
import { keys } from "./keys.js";
import { publicKeyOperation } from "./public-key.js";
import { certificates } from "./certificates.js";
import { digest, hashes } from "./digest.js";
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
async function execute(context: CommandContext, limits: OpensslLimits): Promise<number> {
  context.signal.throwIfAborted();
  const [sub = "help", ...args] = getCommandArguments(context).args;
  const io = new Io(context, Math.min(limits.maxBufferedBytes, (context as { limits?: { maxInputBytes?: number } }).limits?.maxInputBytes ?? Infinity));
  if (["help", "--help", "-help", "-h"].includes(sub)) {
    await io.write(`Usage: openssl <subcommand> [options]\nSubcommands: version, dgst, ${Object.keys(hashes).join(", ")}, rand, base64, enc, genpkey, genrsa, rsa, ecparam, ec, pkey, pkeyutl, req, x509, passwd\n`);
  } else if (["version", "--version", "-v"].includes(sub)) {
    const a = new Arguments(args, "-a -v -b -o -f -p -d", "");
    if (a.positional.length) throw new PublicDiagnostic("unexpected version argument");
    const values = { "-v": "OpenSSL compatible safe-bash toolkit (Web Crypto)", "-b": "built on: portable JavaScript", "-o": "options: Web Crypto, in-memory VFS", "-f": "compiler: TypeScript", "-p": "platform: portable", "-d": "OPENSSLDIR: virtual filesystem" };
    await io.write(Object.entries(values).filter(([flag]) => !args.length && flag === "-v" || a.has("-a") || a.has(flag)).map(([, value]) => value).join("\n") + "\n");
  } else if (sub === "dgst" || Object.hasOwn(hashes, sub)) return digest(sub, args, io);
  else if (sub === "enc" || cipherFlags.includes(`-${sub}`)) await encrypt(sub === "enc" ? args : [`-${sub}`, ...args], io, limits.maxIterations, limits.maxPasswordBytes);
  else if (["genpkey", "genrsa", "rsa", "ecparam", "ec", "pkey"].includes(sub)) await keys(sub, args, io, limits.maxKeyBits, limits.maxIterations);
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
    await io.write(a.has("-d") ? unbase64(input, a.has("-A")) : encodeBase64(input, a.has("-A") ? 0 : 64) + (a.has("-A") || !input.length ? "" : "\n"), a.get("-out"));
  } else if (sub === "passwd") {
    const a = new Arguments(args, "-1 -5 -6 -apr1 -aixmd5 -stdin -table -reverse", "-salt -in");
    const modes = ["-1", "-5", "-6", "-apr1", "-aixmd5"].filter(flag => a.has(flag));
    if (modes.length > 1) throw new PublicDiagnostic("choose one password hash format");
    const mode = (modes[0] ?? "-1").slice(1);
    const fromInput = a.has("-stdin") || a.has("-in");
    if (a.has("-stdin") && a.has("-in") || fromInput && a.positional.length) throw new PublicDiagnostic("choose one password input source");
    const passwords = fromInput ? text.decode(await io.read(a.get("-in"))).split("\n") : a.positional;
    if (fromInput && passwords.at(-1) === "") passwords.pop();
    if (!fromInput && !passwords.length) throw new PublicDiagnostic("password required via argument, -in or -stdin");
    for (let password of passwords) {
      if (password.endsWith("\r")) password = password.slice(0, -1);
      const encoded = utf8.encode(password);
      try {
        if (encoded.length > limits.maxPasswordBytes) throw new PublicDiagnostic("password exceeds maximum password size");
        const salt = a.has("-salt") ? a.get("-salt") : Array.from(crypto.getRandomValues(new Uint8Array(8)), n => "./0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"[n & 63]).join("");
        const hash = await formatCryptPassword(mode, encoded, utf8.encode(salt), limits.maxIterations, context);
        const row = a.has("-table") ? a.has("-reverse")
          ? concatBytes(hash, utf8.encode("\t"), encoded) : concatBytes(encoded, utf8.encode("\t"), hash) : hash;
        await io.write(concatBytes(row, new Uint8Array([10])));
      } finally { encoded.fill(0); }
    }
  } else if (sub === "pkeyutl") {
    return publicKeyOperation(args, io, limits.maxIterations);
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
        const sub = getCommandArguments(context).args[0] ?? "help";
        if (error instanceof HelpRequested) {
          await writeText(context.stderr, `Usage: openssl ${sub} [options] [arguments]\nOptions:\n${error.message}`);
          return {exitCode: 0};
        }
        await writeText(context.stderr, `openssl: ${error instanceof Error ? error.message : String(error)}\nopenssl: Use "openssl ${sub} -help" for summary.\n`);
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
