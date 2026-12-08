import { parseSize, type SizeMode } from "./numeric.js";
import {quoteBytes} from "safe-bash-byte-codec-engine/quote";
import { creationUmask } from "safe-bash-contracts/runtime-control";
import { commandRuntimeIdentity, FsError, getCommandArguments, writeBytes, type CommandContext, type CommandDefinition, type FuseStat, type VirtualShellPlugin } from "safe-bash-contracts";
import { openCommandFile, type CommandFileDescriptor } from "safe-bash-contracts/filesystem-descriptor";
import { statFusePath } from "@poe-code/safe-fs/runtime-core";
import { createOutputOperation } from "safe-bash-contracts/output";
import { shellValueByteLength } from "safe-bash-contracts/value";
import { yieldTurn } from "safe-bash-contracts/yield";
import { PublicDiagnostic, publicDiagnosticMessage } from "safe-bash-contracts/diagnostics";
import { registerDefaultExecutor, pathOf, codeOf } from "safe-bash-io-engine/internal";
import { argumentBytes, TruncateError, helpText as standaloneHelp } from "./arguments.js";
export interface TruncateLimits { readonly maxArgumentBytes: number; readonly maxArguments: number; readonly maxOutputBytes: number; readonly maxEntries: number; }
export interface TruncateCommandsOptions {
 readonly replace?: boolean; readonly umask?: number; readonly limits?: { readonly [K in keyof TruncateLimits]?: TruncateLimits[K] | undefined };
 readonly ioBlockSize?: (path: string, stat: FuseStat, context: CommandContext) => bigint | Promise<bigint>;
 readonly seekEnd?: (path: string, stat: FuseStat, context: CommandContext) => bigint | Promise<bigint>;
}
function settings(options: TruncateCommandsOptions) {
 const limits: TruncateLimits = { maxArgumentBytes: Infinity, maxArguments: Infinity, maxOutputBytes: Infinity, maxEntries: Infinity,
  ...Object.fromEntries(Object.entries(options.limits ?? {}).filter(([, value]) => value !== undefined)) };
 for (const [name, value] of Object.entries(limits)) if (value !== Infinity && (!Number.isSafeInteger(value) || value < (name === "maxDepth" ? 0 : 1))) throw new RangeError(`Invalid truncate limit: ${name}`);
 const umask = options.umask ?? 0o022;
 if (!Number.isInteger(umask) || umask < 0 || umask > 0o777) throw new RangeError("Invalid truncate umask");
 return { limits, umask };
}

const signedMaximum = (1n << 63n) - 1n;
const signedMinimum = -signedMaximum - 1n;
const helpText = "Usage: truncate OPTION... FILE...\nShrink or extend the size of each FILE to the specified size\n\nA FILE argument that does not exist is created.\n\nIf a FILE is larger than the specified size, the extra data is lost.\nIf a FILE is shorter, it is extended and the extended part (hole)\nreads as zero bytes.\n\nMandatory arguments to long options are mandatory for short options too.\n  -c, --no-create        do not create any files\n  -o, --io-blocks        treat SIZE as number of IO blocks instead of bytes\n  -r, --reference=RFILE  base size on RFILE\n  -s, --size=SIZE        set or adjust the file size by SIZE bytes\n      --help     display this help and exit\n      --version  output version information and exit\n\nThe SIZE argument is an integer and optional unit (example: 10K is 10*1024).\nUnits are K,M,G,T,P,E,Z,Y (powers of 1024) or KB,MB,... (powers of 1000).\n\nSIZE may also be prefixed by one of the following modifying characters:\n'+' extend by, '-' reduce by, '<' at most, '>' at least,\n'/' round down to multiple of, '%' round up to multiple of.\n\nGNU coreutils online help: <https://www.gnu.org/software/coreutils/>\nReport truncate translation bugs to <https://translationproject.org/team/>\nFull documentation at: <https://www.gnu.org/software/coreutils/truncate>\nor available locally via: info '(coreutils) truncate invocation'\n";


class TruncateDiagnostic extends Error {
  constructor(readonly detail: string, readonly usage = false) { super(detail); }
}

interface Settings {
  size?: bigint | undefined;
  reference?: string | undefined;
  modifier: SizeMode;
  blocks: boolean;
  noCreate: boolean;
  operands: string[];
  information?: "help" | "version" | undefined;
}

function unicodeLocale(context: CommandContext): boolean {
  const locale = (context.env.LC_ALL || context.env.LC_CTYPE || context.env.LANG || "C").toLowerCase();
  return locale.endsWith("utf-8") || locale.endsWith("utf8");
}

function quote(text: string, filename = false, unicode = false): string {
  return Array.from(quoteBytes(Uint8Array.from(text, character => character.charCodeAt(0)), filename, unicode), byte => String.fromCharCode(byte)).join("");
}

function parse(context: CommandContext, argumentLimit: number, maximumArguments: number, shellDialect: boolean): Settings {
  if (context.args.length > maximumArguments) throw new PublicDiagnostic("argument limit exceeded");
  let total = 0;
  for (const argument of context.args) {
    if (context.argumentValues !== undefined) {
      total += argument.length;
      if (total > argumentLimit) throw new PublicDiagnostic("argument limit exceeded");
      continue;
    }
    for (const character of argument) {
      const point = character.codePointAt(0)!;
      total += point < 128 ? 1 : point < 2048 ? 2 : point < 65536 ? 3 : 4;
      if (total > argumentLimit) throw new PublicDiagnostic("argument limit exceeded");
    }
  }
  const carrier = getCommandArguments(context);
  total = 0;
  for (const value of carrier.values) { total += shellValueByteLength(value); if (total > argumentLimit) throw new PublicDiagnostic("argument limit exceeded"); }
  const args = context.args.map((_argument, index) => Array.from(carrier.bytes(index)!, byte => String.fromCharCode(byte)).join(""));
  const settings: Settings = { modifier: "absolute", blocks: false, noCreate: false, operands: [] };
  const unicode = unicodeLocale(context);
  const long: Readonly<Record<string, string>> = { "no-create": "c", "io-blocks": "o", reference: "r", size: "s", help: "help", version: "version" };
  const apply = (key: string, value = ""): void => {
    if (key === "c") settings.noCreate = true;
    else if (key === "o") settings.blocks = true;
    else if (key === "r") settings.reference = value;
    else if (key === "help" || key === "version") settings.information = key;
    else {
      const parsed = parseSize(argumentBytes(value), settings.modifier);
      if (parsed.error === 3) throw new TruncateDiagnostic("multiple relative modifiers specified", true);
      if (parsed.error === 4) throw new TruncateDiagnostic("division by zero");
      if (parsed.error) throw new TruncateDiagnostic(`Invalid number: ${quote(value.slice(parsed.start), false, unicode)}${parsed.error === 2 ? shellDialect ? ": Value too large for defined data type" : ": Value too large to be stored in data type" : ""}`);
      settings.size = parsed.value;
      settings.modifier = parsed.mode;
    }
  };
  let stopped = false;
  for (let index = 0; index < args.length; index++) {
    const argument = args[index]!;
    if (stopped || argument === "-" || !argument.startsWith("-")) {
      settings.operands.push(argument);
      if (context.env.POSIXLY_CORRECT !== undefined) stopped = true;
    } else if (argument === "--") stopped = true;
    else if (argument.startsWith("--")) {
      const equals = argument.indexOf("=");
      const name = argument.slice(2, equals < 0 ? undefined : equals);
      const matches = Object.keys(long).filter(candidate => candidate.startsWith(name));
      const selected = Object.hasOwn(long, name) ? name : matches.length === 1 ? matches[0] : undefined;
      if (!selected) throw new TruncateDiagnostic(matches.length > 1 ? `option '${argument}' is ambiguous; possibilities: ${matches.map(candidate => `'--${candidate}'`).join(" ")}` : `unrecognized option '${argument}'`, true);
      const key = long[selected]!;
      const required = key === "s" || key === "r";
      if (!required && equals >= 0) throw new TruncateDiagnostic(`option '--${selected}' doesn't allow an argument`, true);
      const value = required ? equals < 0 ? args[++index] : argument.slice(equals + 1) : "";
      if (value === undefined) throw new TruncateDiagnostic(`option '--${selected}' requires an argument`, true);
      apply(key, value);
    } else {
      for (let position = 1; position < argument.length; position++) {
        const key = argument[position]!;
        if (!"cors".includes(key)) throw new TruncateDiagnostic(`invalid option -- '${key}'`, true);
        let value = "";
        if (key === "r" || key === "s") {
          const supplied = argument.slice(position + 1) || args[++index];
          if (supplied === undefined) throw new TruncateDiagnostic(`option requires an argument -- '${key}'`, true);
          value = supplied;
          position = argument.length;
        }
        apply(key, value);
      }
    }
    if (settings.information) return settings;
  }
  if (settings.reference === undefined && settings.size === undefined) throw new TruncateDiagnostic(`you must specify either ${quote("--size", false, unicode)} or ${quote("--reference", false, unicode)}`, true);
  if (settings.reference !== undefined && settings.size !== undefined && settings.modifier === "absolute") throw new TruncateDiagnostic(`you must specify a relative ${quote("--size", false, unicode)} with ${quote("--reference", false, unicode)}`, true);
  if (settings.blocks && settings.size === undefined) throw new TruncateDiagnostic(`${quote("--io-blocks", false, unicode)} was specified but ${quote("--size", false, unicode)} was not`, true);
  if (!settings.operands.length) throw new TruncateDiagnostic("missing file operand", true);
  return settings;
}

function filePath(context: CommandContext, name: string): string {
  let decoded: string;
  try { decoded = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(Uint8Array.from(name, character => character.charCodeAt(0))); }
  catch (error) { if (error instanceof TypeError) throw new FsError("ENOTSUP"); throw error; }
  return pathOf(context, decoded);
}

function ioError(error: unknown, label: string): unknown {
  const code = error instanceof FsError ? error.code : codeOf(error);
  if (!code) return error;
  const descriptions: Partial<Record<FsError["code"], string>> = {
    ENOENT: "No such file or directory", EACCES: "Permission denied", EPERM: "Operation not permitted", EISDIR: "Is a directory",
    ENOTDIR: "Not a directory", EBADF: "Bad file descriptor", EIO: "Input/output error", ENOSPC: "No space left on device",
    EPIPE: "Broken pipe", ESPIPE: "Illegal seek", ELOOP: "Too many levels of symbolic links", ENAMETOOLONG: "File name too long", ENOTSUP: "Operation not supported",
    EFBIG: "File too large", EINVAL: "Invalid argument", EROFS: "Read-only file system", EMFILE: "Too many open files",
  };
  return descriptions[code as FsError["code"]] ? new TruncateDiagnostic(`${label}: ${descriptions[code as FsError["code"]]}`) : error;
}

function observedSize(stat: FuseStat, label: string): bigint {
  if (stat.type !== "file") throw new TruncateDiagnostic(`cannot get the size of ${label}: Operation not supported`);
  if (stat.size < 0n) throw new TruncateDiagnostic(`${label} has unusable, apparently negative size`);
  return stat.size;
}

async function seekSize(handle: CommandFileDescriptor, signal: AbortSignal, label: string): Promise<bigint> {
  let size: bigint;
  try { size = await handle.seekEnd({ signal }); }
  catch (error) { signal.throwIfAborted(); throw ioError(error, `cannot get the size of ${label}`); }
  if (typeof size !== "bigint" || size < 0n || size > signedMaximum) throw new PublicDiagnostic("invalid retained end-seek offset");
  return size;
}

function createDefinition(shellDialect: boolean, options: TruncateCommandsOptions = {}): CommandDefinition {
  const configured = settings(options);
  const configuredUmask = options.umask === undefined ? undefined : configured.umask;
  const creationMode = (context: CommandContext): number => {
    const umask = configuredUmask ?? Reflect.get(context.fs, creationUmask);
    return 0o666 & ~(typeof umask === "number" ? umask : configured.umask);
  };
  const argumentLimit = configured.limits.maxArgumentBytes;
  const outputMaximum = configured.limits.maxOutputBytes;
  const definition: CommandDefinition = { name: "truncate", runtimeIdentity: commandRuntimeIdentity, filesystemRequirements: [{ id: "resize", description: "Resize writable retained files", operations: ["setattr"], mutates: true }], async execute(context) {
    context.signal.throwIfAborted();
    const root = createOutputOperation(context, { async write() { throw new Error("resource scope has no output destination"); } });
    const signal = root.signal;
    const stdout = root.child(context.stdout), stderr = root.child(context.stderr);
    let outputBytes = 0;
    const outputLimit = new PublicDiagnostic("truncate output limit exceeded");
    const emit = async (text: string, error = true, utf8 = false): Promise<void> => {
      const used = outputBytes;
      if (text.length > outputMaximum - used) throw outputLimit;
      let length = text.length;
      if (utf8) {
        length = 0;
        let scanned = 0;
        for (const character of text) {
          if (++scanned % 65536 === 0) await yieldTurn(signal);
          const point = character.codePointAt(0)!;
          length += point < 128 ? 1 : point < 2048 ? 2 : point < 65536 ? 3 : 4;
          if (length > outputMaximum - used) throw outputLimit;
        }
      }
      outputBytes += length;
      const encoder = new TextEncoder();
      for (let offset = 0; offset < text.length;) {
        let end = Math.min(text.length, offset + (utf8 ? 16384 : 65536));
        if (utf8 && end < text.length && text.charCodeAt(end - 1) >= 0xd800 && text.charCodeAt(end - 1) <= 0xdbff) end--;
        const chunk = text.slice(offset, end);
        await writeBytes(error ? stderr.output : stdout.output, utf8 ? encoder.encode(chunk) : Uint8Array.from(chunk, character => character.charCodeAt(0)), signal);
        offset = end;
      }
    };
    const report = async (error: unknown): Promise<void> => {
      signal.throwIfAborted();
      if (error instanceof TruncateError) {
        await emit(`truncate: ${error.message}\n${error.usage ? "Try 'truncate --help' for more information.\n" : ""}`, true, !error.raw);
        return;
      }
      if (!(error instanceof TruncateDiagnostic)) throw error;
      await emit(`truncate: ${error.detail}\n${error.usage ? "Try 'truncate --help' for more information.\n" : ""}`);
    };
    let outcome: { exitCode: number } | { error: unknown };
    try {
      const settings = parse(context, argumentLimit, configured.limits.maxArguments, shellDialect);
      const unicode = unicodeLocale(context);
      if (settings.information) {
        await emit(settings.information === "help" ? shellDialect ? helpText : standaloneHelp : shellDialect ? "truncate (virtual-bash)\n" : "truncate (safe-bash; GNU coreutils 9.7 semantics)\n", false);
        outcome = { exitCode: 0 };
      } else {
        let reference: bigint | undefined;
        if (settings.reference !== undefined) {
          const label = quote(settings.reference, true, unicode);
          let path: string;
          let stat: FuseStat;
          try { path = filePath(context, settings.reference); stat = await root.acquire(signal => statFusePath(context.fs, path, { signal }), () => {}); }
          catch (error) { signal.throwIfAborted(); throw ioError(error, `cannot stat ${label}`); }
          if (stat.type === "file") reference = observedSize(stat, label);
          else if (options.seekEnd) {
            try { reference = await root.acquire(signal => options.seekEnd!(path, stat, { ...context, signal }), () => {}); }
            catch (error) { signal.throwIfAborted(); throw ioError(error, `cannot get the size of ${label}`); }
            if (typeof reference !== "bigint" || reference < 0n || reference > signedMaximum) throw new FsError("EINVAL");
          } else {
            let handle: CommandFileDescriptor | undefined;
            try {
              handle = await openCommandFile({ ...context, signal, registerCleanup: root.registerCleanup }, path, { flag: "r" });
              reference = await seekSize(handle, signal, label);
            } catch (error) {
              signal.throwIfAborted();
              throw ioError(error instanceof FsError && error.code === "EISDIR" ? new FsError("ENOTSUP") : error, `cannot get the size of ${label}`);
            } finally { await handle?.release().catch(reason => { handle!.acknowledgeReleaseFailure(reason); }); }
          }
        }
        let exitCode = 0;
        for (let index = 0; index < settings.operands.length; index++) {
          if (index % 64 === 0) await yieldTurn(signal);
          signal.throwIfAborted();
          if (index >= configured.limits.maxEntries) throw new PublicDiagnostic("entry limit exceeded");
          const name = settings.operands[index]!;
          const label = quote(name, true, unicode);
          let handle: CommandFileDescriptor;
          try {
            if (!context.fs.setattr) throw new FsError("ENOTSUP");
            const path = filePath(context, name);
            if (!settings.noCreate && path.endsWith("/")) throw new FsError("EISDIR");
            handle = await openCommandFile({ ...context, signal, registerCleanup: root.registerCleanup }, path, {
              flag: settings.noCreate ? "r" : "a", access: "write", mode: creationMode(context),
            });
          } catch (error) {
            signal.throwIfAborted();
            if (settings.noCreate && error instanceof FsError && error.code === "ENOENT") continue;
            await report(ioError(error, `cannot open ${label} for writing`));
            exitCode = 1;
            continue;
          }
          try {
            let size = settings.size ?? reference!;
            let stat: FuseStat | undefined;
            if (settings.blocks || settings.modifier !== "absolute" && reference === undefined) {
              try { stat = await handle.getattr({ signal }); }
              catch (error) { signal.throwIfAborted(); throw ioError(error, `cannot fstat ${label}`); }
            }
            if (settings.blocks) {
              let block: bigint | undefined;
              try { block = stat!.ioBlockSize ?? stat!.preferredIoBlockSize ?? await root.acquire(signal => options.ioBlockSize?.(filePath(context, name), stat!, { ...context, signal }), () => {}); }
              catch (error) { signal.throwIfAborted(); throw ioError(error, `cannot get the I/O block size of ${label}`); }
              if (typeof block !== "bigint" || block <= 0n) throw new TruncateDiagnostic(`cannot get the I/O block size of ${label}: Operation not supported`);
              if (size < signedMinimum / block || size > signedMaximum / block) throw new TruncateDiagnostic(`overflow in ${size} * ${block} byte blocks for file ${label}`);
              size *= block;
            }
            if (settings.modifier !== "absolute") {
              const base = reference ?? (stat!.type === "file" ? observedSize(stat!, label) : await seekSize(handle, signal, label));
              if (settings.modifier === "minimum") size = base > size ? base : size;
              else if (settings.modifier === "maximum") size = base < size ? base : size;
              else if (settings.modifier === "down") size = base / size * size;
              else if (settings.modifier === "up") {
                size = (base + size - 1n) / size * size;
                if (size > signedMaximum) throw new TruncateDiagnostic(`overflow rounding up size of file ${label}`);
              } else {
                if (size > signedMaximum - base) throw new TruncateDiagnostic(`overflow extending size of file ${label}`);
                size += base;
              }
            }
            if (size < 0n) size = 0n;
            try {
              await handle.setattr({ size }, { signal });
            } catch (error) { signal.throwIfAborted(); throw ioError(error, `failed to truncate ${label} at ${size} bytes`); }
          } catch (error) { await report(error); exitCode = 1; }
          try { await handle.release(); }
          catch (error) { handle.acknowledgeReleaseFailure(error); await report(ioError(error, `failed to close ${label}`)); exitCode = 1; }
        }
        outcome = { exitCode };
      }
    } catch (error) {
      try {
        signal.throwIfAborted();
        if (error === outputLimit) outcome = { exitCode: 1 };
        else if (error instanceof TruncateDiagnostic || error instanceof TruncateError) { await report(error); outcome = { exitCode: 1 }; }
        else if (error instanceof PublicDiagnostic) {
          await emit(`truncate: ${publicDiagnosticMessage(error, context.onInternalError)}\n`, true, true);
          outcome = { exitCode: 1 };
        } else outcome = { error };
      } catch (failure) { outcome = failure === outputLimit ? { exitCode: 1 } : { error: failure }; }
    }
    try { await root.close(); } catch (error) { if (!("error" in outcome) && outcome.exitCode === 0) outcome = { error }; }
    context.signal.throwIfAborted();
    if ("error" in outcome) throw outcome.error;
    return outcome;
  } };
  return registerDefaultExecutor(definition, options);
}

export const createTruncateCommand = /* @__PURE__ */ createDefinition.bind(undefined, false);
export const truncateCommand = /* @__PURE__ */ createDefinition.bind(undefined, true);
export { evalSyncTruncate } from "./sync.js";
export function createTruncateCommands(options: TruncateCommandsOptions = {}): readonly CommandDefinition[] { return [createTruncateCommand(options)]; }
export function truncateCommands(options: TruncateCommandsOptions = {}): VirtualShellPlugin {
 const commands = createTruncateCommands(options);
 return { name: "truncate-commands", setup(host) {
  if (!options.replace) for (const command of commands) if (host.commands.has(command.name)) throw new Error(`Command already registered: ${command.name}`);
  for (const command of commands) host.commands.register(command, { replace: options.replace ?? false });
 } };
}
