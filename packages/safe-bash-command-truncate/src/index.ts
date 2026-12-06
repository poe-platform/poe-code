import {quoteBytes} from "safe-bash-byte-codec-engine/quote";
import { creationUmask } from "safe-bash-contracts/runtime-control";
import { commandRuntimeIdentity, FsError, dirname, getCommandArguments, writeBytes, type CommandContext, type CommandDefinition, type FileReadHandle, type FileResizeHandle, type FileResizeOperation, type FileStat, type VirtualShellPlugin } from "safe-bash-contracts";
import { createOutputOperation } from "safe-bash-contracts/output";
import { shellValueByteLength } from "safe-bash-contracts/value";
import { yieldTurn } from "safe-bash-contracts/yield";
import { PublicDiagnostic, publicDiagnosticMessage } from "safe-bash-contracts/diagnostics";
import { registerDefaultExecutor, pathOf, codeOf } from "safe-bash-io-engine/internal";
import { parseArguments, TruncateError, helpText as portableHelp, quote as portableQuote } from "./arguments.js";
export interface TruncateLimits { readonly maxArgumentBytes: number; readonly maxArguments: number; readonly maxOutputBytes: number; readonly maxEntries: number; }
export interface TruncateCommandsOptions {
 readonly replace?: boolean; readonly umask?: number; readonly limits?: { readonly [K in keyof TruncateLimits]?: TruncateLimits[K] | undefined };
 readonly ioBlockSize?: (path: string, stat: FileStat, context: CommandContext) => number | Promise<number>;
 readonly seekEnd?: (path: string, stat: FileStat, context: CommandContext) => number | Promise<number>;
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
  modifier: "absolute" | "relative" | "minimum" | "maximum" | "down" | "up";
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

function number(text: string, unicode: boolean): bigint {
  let offset = 0;
  const negative = text[0] === "-";
  if (negative || text[0] === "+") offset++;
  const start = offset;
  let value = 0n;
  while (text.charCodeAt(offset) >= 48 && text.charCodeAt(offset) <= 57) {
    value = value > -signedMinimum ? -signedMinimum + 1n : value * 10n + BigInt(text.charCodeAt(offset) - 48);
    offset++;
  }
  const powers: Readonly<Record<string, number>> = { E: 6, g: 3, G: 3, k: 1, K: 1, m: 2, M: 2, P: 5, Q: 10, R: 9, t: 4, T: 4, Y: 8, Z: 7 };
  let invalid = false;
  if (offset === start) {
    if (offset === 0 && Object.hasOwn(powers, text[0] ?? "")) value = 1n;
    else invalid = true;
  }
  if (negative) value = -value;
  let overflow = value < signedMinimum || value > signedMaximum;
  if (offset < text.length) {
    const power = powers[text[offset]!];
    if (power === undefined) invalid = true;
    else {
      offset++;
      let base = 1024n;
      if (text.slice(offset, offset + 2) === "iB") offset += 2;
      else if (text[offset] === "B" || text[offset] === "D") { base = 1000n; offset++; }
      value *= base ** BigInt(power);
      overflow ||= value < signedMinimum || value > signedMaximum;
      invalid ||= offset !== text.length;
    }
  }
  if (invalid || overflow) throw new TruncateDiagnostic(`Invalid number: ${quote(text, false, unicode)}${overflow && !invalid ? ": Value too large for defined data type" : ""}`);
  return value;
}

function parse(context: CommandContext, argumentLimit: number, maximumArguments: number): Settings {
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
      let offset = 0;
      while (value.charCodeAt(offset) === 32 || value.charCodeAt(offset) >= 9 && value.charCodeAt(offset) <= 13) offset++;
      const modifiers: Readonly<Record<string, Settings["modifier"]>> = { "<": "maximum", ">": "minimum", "/": "down", "%": "up" };
      if (Object.hasOwn(modifiers, value[offset] ?? "")) settings.modifier = modifiers[value[offset++]!]!;
      while (value.charCodeAt(offset) === 32 || value.charCodeAt(offset) >= 9 && value.charCodeAt(offset) <= 13) offset++;
      if (value[offset] === "+" || value[offset] === "-") {
        if (settings.modifier !== "absolute") throw new TruncateDiagnostic("multiple relative modifiers specified", true);
        settings.modifier = "relative";
      }
      settings.size = number(value.slice(offset), unicode);
      if ((settings.modifier === "down" || settings.modifier === "up") && settings.size === 0n) throw new TruncateDiagnostic("division by zero");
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

function ioError(error: unknown, label: string, retained: boolean): unknown {
  const code = error instanceof FsError ? error.code : retained ? undefined : codeOf(error);
  if (!code) return error;
  const descriptions: Partial<Record<FsError["code"], string>> = {
    ENOENT: "No such file or directory", EACCES: "Permission denied", EPERM: "Operation not permitted", EISDIR: "Is a directory",
    ENOTDIR: "Not a directory", EBADF: "Bad file descriptor", EIO: "Input/output error", ENOSPC: "No space left on device",
    EPIPE: "Broken pipe", ESPIPE: "Illegal seek", ELOOP: "Too many levels of symbolic links", ENAMETOOLONG: "File name too long", ENOTSUP: "Operation not supported",
    EFBIG: "File too large", EINVAL: "Invalid argument", EROFS: "Read-only file system", EMFILE: "Too many open files",
  };
  return descriptions[code as FsError["code"]] ? new TruncateDiagnostic(`${label}: ${descriptions[code as FsError["code"]]}`) : error;
}

function interrupt<Value>(pending: Promise<Value>, signal: AbortSignal): Promise<Value> {
  return new Promise((resolve, reject) => {
    const abort = (): void => { signal.removeEventListener("abort", abort); reject(signal.reason); };
    signal.addEventListener("abort", abort, { once: true });
    pending.then(value => { signal.removeEventListener("abort", abort); resolve(value); }, error => { signal.removeEventListener("abort", abort); reject(error); });
    if (signal.aborted) abort();
  });
}

function observedSize(stat: FileStat, label: string): bigint {
  if (stat.type !== "file") throw new TruncateDiagnostic(`cannot get the size of ${label}: Operation not supported`);
  if (!Number.isSafeInteger(stat.size)) throw new PublicDiagnostic("file size is not a safe integer");
  if (stat.size < 0) throw new TruncateDiagnostic(`${label} has unusable, apparently negative size`);
  return BigInt(stat.size);
}

function createDefinition(retained: boolean, options: TruncateCommandsOptions = {}): CommandDefinition {
  const configured = settings(options);
  const configuredUmask = options.umask === undefined ? undefined : configured.umask;
  const creationMode = (context: CommandContext): number => {
    const umask = configuredUmask ?? Reflect.get(context.fs, creationUmask);
    return 0o666 & ~(typeof umask === "number" ? umask : configured.umask);
  };
  const argumentLimit = configured.limits.maxArgumentBytes;
  const outputMaximum = configured.limits.maxOutputBytes;
  const definition: CommandDefinition = { name: "truncate", runtimeIdentity: commandRuntimeIdentity, filesystemRequirements: retained ? [{ id: "resize", description: "Resize writable VFS entries through retained handles or atomic operations", capabilities: [], anyOf: [["retainedResize"], ["atomicResize"]], mutates: true }] : [{ id: "resize", description: "Resize existing files", capabilities: ["stat", "truncate"], mutates: true }, { id: "create", description: "Create missing files without replacing existing bytes", capabilities: ["stat", "truncate", "append"], mutates: true }], async execute(context) {
    context.signal.throwIfAborted();
    const retirementController = new AbortController();
    const invocationSignal = retained || !context.registerCleanup ? context.signal : AbortSignal.any([context.signal, retirementController.signal]);
    const root = createOutputOperation({ signal: invocationSignal, registerCleanup(cleanup) {
      let retirement: Promise<void> | undefined;
      context.registerCleanup?.(() => {
        if (!retained) retirementController.abort(new Error("truncate invocation is closed"));
        return retirement ??= Promise.resolve(cleanup()).catch(() => { /* Invocation execution reports cleanup failures. */ });
      });
    } }, { async write() { throw new Error("resource scope has no output destination"); } });
    const signal = root.signal;
    const stdout = root.child(context.stdout), stderr = root.child(context.stderr);
    const closures = new WeakMap<FileReadHandle | FileResizeHandle, Promise<void>>();
    const active = new WeakMap<FileReadHandle | FileResizeHandle, Promise<void>>();
    const closeHandle = (handle: FileReadHandle | FileResizeHandle): Promise<void> => {
      let closing = closures.get(handle);
      if (!closing) {
        closing = Promise.resolve().then(async () => { await active.get(handle); await handle.close(); });
        closures.set(handle, closing);
      }
      return closing;
    };
    const closeReference = async (handle: FileReadHandle): Promise<void> => {
      try { await closeHandle(handle); } catch { /* Reference close failures are nonfatal GNU compatibility behavior. */ }
    };
    const useHandle = <Value>(handle: FileReadHandle | FileResizeHandle, start: (signal: AbortSignal) => Value | Promise<Value>): Promise<Value> => root.acquire(signal => {
      let finish!: () => void;
      active.set(handle, new Promise<void>(resolve => { finish = resolve; }));
      try { return Promise.resolve(start(signal)).finally(finish); }
      catch (error) { finish(); throw error; }
    }, () => {});
    const seekSize = async (handle: FileReadHandle | FileResizeHandle, label: string): Promise<bigint> => {
      try {
        const end = await useHandle(handle, signal => {
          const seekEnd = handle.seekEnd;
          signal.throwIfAborted();
          if (typeof seekEnd !== "function") throw new FsError("ENOTSUP");
          return Reflect.apply(seekEnd, handle, [{ signal }]);
        });
        if (typeof end !== "bigint" || end < 0n || end > signedMaximum) throw new PublicDiagnostic("invalid retained end-seek offset");
        return end;
      } catch (error) { signal.throwIfAborted(); throw ioError(error, `cannot get the size of ${label}`, retained); }
    };
    const openPortable = async (path: string, label: string, noCreate: boolean): Promise<FileResizeHandle> => {
      const fs = context.fs;
      let stat: FileStat | undefined;
      try { stat = await root.acquire(signal => fs.stat(path, { signal }), () => {}); }
      catch (error) { signal.throwIfAborted(); if (!(error instanceof FsError) || error.code !== "ENOENT") throw error; }
      if (stat === undefined && noCreate) throw new FsError("ENOENT");
      if (stat?.type === "directory") throw new FsError("EISDIR");
      const check = (capabilities: typeof fs.capabilities): void => {
        if (capabilities.readOnly) throw new FsError("EROFS");
        if (capabilities.truncate === false || typeof fs.truncate !== "function" || capabilities.stat === false || stat === undefined && capabilities.append === false) throw new FsError("ENOTSUP");
      };
      check(fs.capabilities);
      if (fs.capabilitiesFor) {
        let candidate = path;
        while (true) {
          try { check(await root.acquire(signal => fs.capabilitiesFor!(candidate, { signal }), () => {})); break; }
          catch (error) { signal.throwIfAborted(); if (!(error instanceof FsError) || error.code !== "ENOENT" || candidate === "/") throw error; candidate = dirname(candidate); }
        }
      }
      if (stat === undefined) {
        await root.acquire(signal => fs.writeFile(path, new Uint8Array(), { flag: "a", mode: creationMode(context), signal }), () => {});
        stat = await root.acquire(signal => fs.stat(path, { signal }), () => {});
      }
      const observed = stat;
      return { stat: async () => observed,
        async truncate(length, options) { await fs.truncate!(path, length, !context.registerCleanup ? { ...options, signal: context.signal } : options); },
        async seekEnd() {
          if (!options.seekEnd) throw new TruncateDiagnostic(`cannot get the size of ${label}: Operation not supported (seek-end measurement is unavailable)`);
          const measured = await options.seekEnd(path, observed, { ...context, signal });
          if (!Number.isSafeInteger(measured) || measured < 0) throw new TruncateDiagnostic(`${label} has unusable size: Operation not supported`);
          return BigInt(measured);
        },
        async close() {},
      };
    };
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
      let settings: Settings;
      if (retained) settings = parse(context, argumentLimit, configured.limits.maxArguments);
      else {
        const values = getCommandArguments(context);
        let total = 0;
        for (const value of values.values) { total += shellValueByteLength(value); if (total > argumentLimit) throw new FsError("EFBIG", { message: "argument byte limit exceeded" }); }
        if (values.values.length > configured.limits.maxArguments) throw new PublicDiagnostic("argument count limit exceeded");
        const parsed = parseArguments(context.args, Object.hasOwn(context.env, "POSIXLY_CORRECT"), values);
        const modifiers = { absolute: "absolute", relative: "relative", "<": "maximum", ">": "minimum", "/": "down", "%": "up" } as const;
        settings = { size: parsed.size, reference: parsed.reference, modifier: modifiers[parsed.mode], blocks: parsed.ioBlocks, noCreate: parsed.noCreate, operands: [...parsed.files], information: parsed.display };
      }
      const unicode = unicodeLocale(context);
      if (settings.information) {
        await emit(settings.information === "help" ? retained ? helpText : portableHelp : retained ? "truncate (virtual-bash)\n" : "truncate (safe-bash; GNU coreutils 9.7 semantics)\n", false);
        outcome = { exitCode: 0 };
      } else {
        let reference: bigint | undefined;
        if (settings.reference !== undefined) {
          const label = retained ? quote(settings.reference, true, unicode) : portableQuote(settings.reference);
          let stat: FileStat;
          try {
            const filesystem = context.fs;
            const path = filePath(context, settings.reference);
            const referenceStat = filesystem.stat;
            signal.throwIfAborted();
            stat = retained ? await interrupt(Promise.resolve(Reflect.apply(referenceStat, filesystem, [path, { signal }])), signal) : await root.acquire(signal => Reflect.apply(referenceStat, filesystem, [path, { signal }]), () => {});
          }
          catch (error) { signal.throwIfAborted(); throw ioError(error, `cannot stat ${label}`, retained); }
          if (stat.type === "file" || !retained && stat.type === "symlink") reference = observedSize({ ...stat, type: "file" }, label);
          else if (options.seekEnd) {
            signal.throwIfAborted();
            try {
              const measured = await root.acquire(signal => options.seekEnd!(filePath(context, settings.reference!), stat, { ...context, signal }), () => {});
              signal.throwIfAborted();
              if (!Number.isSafeInteger(measured) || measured < 0) throw new FsError("EINVAL");
              reference = BigInt(measured);
            } catch (error) { signal.throwIfAborted(); throw ioError(error, `cannot get the size of ${label}`, retained); }
          } else if (!retained) {
            throw new TruncateDiagnostic(`cannot get the size of ${label}: Operation not supported (seek-end measurement is unavailable)`);
          } else {
            let handle: FileReadHandle;
            try {
              const filesystem = context.fs;
              const path = filePath(context, settings.reference);
              const capabilitiesFor = filesystem.capabilitiesFor;
              signal.throwIfAborted();
              const capabilities = await interrupt(Promise.resolve((capabilitiesFor == null ? undefined : Reflect.apply(capabilitiesFor, filesystem, [path, { allowDirectory: true, signal }])) ?? filesystem.capabilities), signal);
              signal.throwIfAborted();
              const retainedRead = capabilities.retainedRead;
              signal.throwIfAborted();
              if (retainedRead !== true) throw new FsError("ENOTSUP");
              const openReadFile = filesystem.openReadFile;
              signal.throwIfAborted();
              if (typeof openReadFile !== "function") throw new FsError("ENOTSUP");
              handle = await root.acquire(signal => Reflect.apply(openReadFile, filesystem, [path, { allowDirectory: true, signal }]), closeReference);
            } catch (error) { signal.throwIfAborted(); throw ioError(error, `cannot get the size of ${label}`, retained); }
            try { reference = await seekSize(handle, label); }
            finally { await closeReference(handle); }
          }
        }
        let exitCode = 0;
        for (let index = 0; index < settings.operands.length; index++) {
          if (index % 64 === 0) await yieldTurn(signal);
          signal.throwIfAborted();
          if (index >= configured.limits.maxEntries) throw new PublicDiagnostic("entry limit exceeded");
          const name = settings.operands[index]!;
          const label = retained ? quote(name, true, unicode) : portableQuote(name);
          let handle: FileResizeHandle;
          try {
            const path = filePath(context, name);
            const filesystem = context.fs;
            if (!retained) {
              handle = await openPortable(path, label, settings.noCreate);
            } else {
            const capabilitiesFor = filesystem.capabilitiesFor;
            signal.throwIfAborted();
            const capabilities = await interrupt(Promise.resolve((capabilitiesFor == null ? undefined : Reflect.apply(capabilitiesFor, filesystem, [path, { create: !settings.noCreate, signal }])) ?? filesystem.capabilities), signal);
            signal.throwIfAborted();
            const readOnly = capabilities.readOnly;
            signal.throwIfAborted();
            if (readOnly === true) throw new FsError("EROFS");
            const retainedResize = capabilities.retainedResize;
            signal.throwIfAborted();
            if (retainedResize !== true && capabilities.atomicResize === true) {
              signal.throwIfAborted();
              const resize = filesystem.resizeFile;
              signal.throwIfAborted();
              if (typeof resize !== "function") throw new FsError("ENOTSUP");
              const operation: FileResizeOperation = { size: settings.size ?? reference!, modifier: settings.modifier,
                ...(reference === undefined ? {} : { referenceSize: reference }), ioBlocks: settings.blocks };
              await root.acquire(signal => Reflect.apply(resize, filesystem, [path, operation,
                { create: !settings.noCreate, mode: creationMode(context), signal }]), () => {});
              signal.throwIfAborted();
              continue;
            }
            if (retainedResize !== true) throw new FsError("ENOTSUP");
            const openResizeFile = filesystem.openResizeFile;
            signal.throwIfAborted();
            if (typeof openResizeFile !== "function") throw new FsError("ENOTSUP");
            handle = await root.acquire(signal => Reflect.apply(openResizeFile, filesystem, [path, { create: !settings.noCreate, mode: creationMode(context), signal }]), closeHandle);
            }
          } catch (error) {
            signal.throwIfAborted();
            if (settings.noCreate && error instanceof FsError && error.code === "ENOENT") continue;
            await report(ioError(error, `cannot open ${label} for writing`, retained));
            exitCode = 1;
            continue;
          }
          try {
            let size = settings.size ?? reference!;
            let stat: FileStat | undefined;
            if (!retained || settings.blocks || settings.modifier !== "absolute" && reference === undefined) {
              try { stat = await useHandle(handle, signal => {
                const stat = handle.stat;
                signal.throwIfAborted();
                return Reflect.apply(stat, handle, [{ signal }]);
              }); }
              catch (error) { signal.throwIfAborted(); throw ioError(error, `cannot fstat ${label}`, retained); }
            }
            if (settings.blocks) {
              let hint: number | undefined;
              try { hint = stat!.ioBlockSize ?? (retained ? stat!.preferredIoBlockSize : undefined) ?? await root.acquire(signal => options.ioBlockSize?.(filePath(context, name), stat!, { ...context, signal }), () => {}); }
              catch (error) { signal.throwIfAborted(); throw ioError(error, `cannot get the I/O block size of ${label}`, retained); }
              signal.throwIfAborted();
              if (!retained && hint === undefined) throw new TruncateDiagnostic(`cannot truncate ${label}: Operation not supported (I/O block size is unavailable)`);
              if (!retained && (!Number.isSafeInteger(hint) || hint! <= 0)) throw new TruncateDiagnostic(`cannot truncate ${label}: Operation not supported (invalid I/O block size)`);
              if (hint === undefined || !Number.isSafeInteger(hint) || hint <= 0) throw new TruncateDiagnostic(`cannot get the I/O block size of ${label}: Operation not supported`);
              const block = BigInt(hint);
              if (size < signedMinimum / block || size > signedMaximum / block) throw new TruncateDiagnostic(`overflow in ${size} * ${block} byte blocks for file ${label}`);
              size *= block;
            }
            if (settings.modifier !== "absolute") {
              const base = reference ?? (stat!.type === "file" ? observedSize(stat!, label) : await seekSize(handle, label));
              if (settings.modifier === "minimum") size = base > size ? base : size;
              else if (settings.modifier === "maximum") size = base < size ? base : size;
              else if (settings.modifier === "down") size = base / size * size;
              else if (settings.modifier === "up") {
                size = (base + size - 1n) / size * size;
                if (size > signedMaximum) throw new TruncateDiagnostic(retained ? `overflow rounding up size of file ${label}` : `overflow extending size of file ${label}`);
              } else {
                if (size > signedMaximum - base) throw new TruncateDiagnostic(`overflow extending size of file ${label}`);
                size += base;
              }
            }
            if (size < 0n) size = 0n;
            try {
              if (size > BigInt(Number.MAX_SAFE_INTEGER)) { if (!retained) throw new TruncateDiagnostic(`failed to truncate ${label} at ${size} bytes: Operation not supported (size exceeds exact filesystem integer range)`); throw new FsError("EFBIG"); }
              await useHandle(handle, signal => {
                const truncate = handle.truncate;
                signal.throwIfAborted();
                return Reflect.apply(truncate, handle, [Number(size), { signal }]);
              });
            } catch (error) { signal.throwIfAborted(); throw ioError(error, `failed to truncate ${label} at ${size} bytes`, retained); }
          } catch (error) { await report(error); exitCode = 1; }
          try { await closeHandle(handle); }
          catch (error) { await report(ioError(error, `failed to close ${label}`, retained)); exitCode = 1; }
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

// Portable callers retain the path-based filesystem contract; shell defaults require retained identity.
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
