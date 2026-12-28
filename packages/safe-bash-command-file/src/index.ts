import { statFusePath, resolveFusePath, readlinkFusePath } from "@poe-code/safe-fs/runtime-core";
import { utf8ByteLength } from "safe-bash-byte-engine";
import { FsError, readBytes, type ByteSource, type CommandContext, type CommandDefinition, type FuseStat, type FuseFileHandle, type VirtualShellPlugin } from "safe-bash-contracts";
import { pathOf } from "safe-bash-contracts/path";
import { registerDefaultExecutor } from "safe-bash-contracts/command";
import { classify, type Classification, type ClassificationOptions } from "./classify.js";
import { filenameWidth, limitMessage, FileFailure, FileLimitError, settings, SharedBudget, type FileCommandsOptions } from "./shared.js";

export type { FileCommandsOptions, FileLimits } from "./shared.js";

const profile = "virtual-bash-file-v1";
const help = "Usage: file [-bEihkLNnprs0] [-e TEST] [-P NAME=VALUE] [-F SEPARATOR] [-f NAMEFILE] [--mime-type] [--mime-encoding] [--apple] [--extension] [--] FILE...\nClassify bounded VFS content; '-' reads stdin. -h is the default unless POSIXLY_CORRECT is set.\nOptions: --brief, --mime, --dereference, --no-dereference, --no-buffer, --special-files, --separator, --print0, --files-from, --error, --keep-going, --exclude, --exclude-quiet, --no-pad, --raw, --preserve-date, --parameter, --help, -v/--version\nNo decompression, external magic database, or complete format validation.\n";

interface Arguments extends ClassificationOptions {
  keepGoing: boolean;
  error: boolean;
  noPad: boolean;
  raw: boolean;
  preserveDate: boolean;
  exclude: Set<string>;
  parameters: NonNullable<ClassificationOptions["parameters"]>;
  brief: boolean;
  follow: boolean;
  specialFiles: boolean;
  apple: boolean;
  mimeType: boolean;
  mimeEncoding: boolean;
  extension: boolean;
  separator: string;
  print0: number;
  noBuffer: boolean;
  action?: "help" | "version";
  names: string[];
  stdinUsed: boolean;
}

// Include unsupported file/libmagic options so their prefixes stay ambiguous.
const longOptions = [
  "--apple", "--brief", "--checking-printout", "--compile", "--debug", "--dereference",
  "--error", "--exclude", "--exclude-quiet", "--extension", "--files-from", "--help",
  "--keep-going", "--list", "--magic-file", "--mime", "--mime-encoding", "--mime-type",
  "--no-buffer", "--no-dereference", "--no-pad", "--no-sandbox", "--parameter",
  "--preserve-date", "--print0", "--raw", "--separator", "--special-files",
  "--uncompress", "--uncompress-noreport", "--version",
];

function resolveLongOption(flag: string): string {
  if (longOptions.includes(flag)) return flag;
  const matches = longOptions.filter(option => option.startsWith(flag));
  return matches.length === 1 ? matches[0]! : flag;
}

async function parse(context: CommandContext, budget: SharedBudget, process: (names: string[], format: Arguments) => Promise<void>): Promise<Arguments> {
  const args = context.args;
  const result: Arguments = { keepGoing: false, error: false, noPad: false, raw: false, preserveDate: false, exclude: new Set(), parameters: {}, brief: false, follow: context.env.POSIXLY_CORRECT !== undefined, specialFiles: false, apple: false, mimeType: false, mimeEncoding: false, extension: false, separator: ":", print0: 0, noBuffer: false, names: [], stdinUsed: false };
  let argumentBytes = 0;
  budget.check(args.length, budget.limits.maxArgumentBytes, "argument");
  for (const argument of args) {
    budget.check(argument.length + 1, budget.limits.maxArgumentBytes - argumentBytes, "argument");
    budget.work(argument.length);
    argumentBytes += utf8ByteLength(argument) + 1;
    budget.check(argumentBytes, budget.limits.maxArgumentBytes, "argument");
  }
  let options = true;
  let hasList = false;
  let listedEntries = 0;
  for (let index = 0; index < args.length; index++) {
    const argument = args[index]!;
    if (options && argument === "--") { options = false; continue; }
    if (!options || !argument.startsWith("-") || argument === "-") { result.names.push(argument); continue; }
    const long = argument.startsWith("--");
    const equals = long ? argument.indexOf("=") : -1;
    const flags = long ? [resolveLongOption(equals < 0 ? argument : argument.slice(0, equals))] : Array.from(argument.slice(1), flag => `-${flag}`);
    for (let position = 0; position < flags.length; position++) {
      const flag = flags[position]!;
      if (flag === "-F" || flag === "--separator" || flag === "-f" || flag === "--files-from" || flag === "-e" || flag === "--exclude" || flag === "--exclude-quiet" || flag === "-P" || flag === "--parameter") {
        const attached = long ? (equals < 0 ? undefined : argument.slice(equals + 1))
          : (position + 1 < flags.length ? argument.slice(position + 2) : undefined);
        const value = attached ?? args[++index];
        if (value === undefined) throw new FileFailure(`option '${flag}' requires an argument`);
        if (flag === "-F" || flag === "--separator") result.separator = value;
        else if (flag === "-e" || flag === "--exclude" || flag === "--exclude-quiet") {
          if (["apptype", "ascii", "cdf", "compress", "csv", "elf", "encoding", "soft", "tar", "json", "simh", "text", "tokens"].includes(value)) result.exclude.add(value);
          else if (flag !== "--exclude-quiet") throw new FileFailure(`unknown test '${await budget.escapeName(value)}'`);
        } else if (flag === "-P" || flag === "--parameter") {
          const equals = value.indexOf("=");
          const name = value.slice(0, equals);
          const digits = value.slice(equals + 1);
          if (equals < 1 || !["bytes", "encoding", "regex", "elf_notes", "elf_phnum", "elf_shnum", "elf_shsize", "indir", "name"].includes(name)
            || !digits.length || ![...digits].every(character => character >= "0" && character <= "9") || !Number.isSafeInteger(Number(digits))) {
            throw new FileFailure(`invalid parameter '${await budget.escapeName(value)}'`);
          }
          Object.assign(result.parameters, { [name]: Number(digits) });
        } else {
          hasList = true;
          if (value !== "-" || !result.stdinUsed) {
            if (value === "-") result.stdinUsed = true;
            const names: string[] = [];
            argumentBytes += await readNames(context, value, budget, budget.limits.maxArgumentBytes - argumentBytes, async name => {
              budget.check(++listedEntries + result.names.length, budget.limits.maxEntries, "entry");
              if (result.noBuffer) await process([name], result);
              else names.push(name);
            });
            if (!result.noBuffer) await process(names, result);
          }
        }
        break;
      }
      if (long && equals >= 0) throw new FileFailure(`unsupported option '${await budget.escapeName(argument)}'`);
      switch (flag) {
        case "-b": case "--brief": result.brief = true; break;
        case "-s": case "--special-files": result.specialFiles = true; break;
        case "-L": case "--dereference": result.follow = true; break;
        case "-h": case "--no-dereference": result.follow = false; break;
        case "-i": case "--mime": result.mimeType = result.mimeEncoding = true; break;
        case "--apple": result.apple = true; break;
        case "--mime-type": result.mimeType = true; break;
        case "--mime-encoding": result.mimeEncoding = true; break;
        case "--extension": result.extension = true; break;
        case "-0": case "--print0": result.print0 = Math.min(2, result.print0 + 1); break;
        case "-n": case "--no-buffer": result.noBuffer = true; break;
        case "--help": result.action = "help"; return result;
        case "-E": case "--error": result.error = true; break;
        case "-k": case "--keep-going": result.keepGoing = true; break;
        case "-N": case "--no-pad": result.noPad = true; break;
        case "-r": case "--raw": result.raw = true; break;
        case "-p": case "--preserve-date": result.preserveDate = true; break;
        case "-v": case "--version": result.action = "version"; return result;
        default: throw new FileFailure(`unsupported option '${await budget.escapeName(flag)}'`);
      }
    }
  }
  budget.check(result.names.length + listedEntries, budget.limits.maxEntries, "entry");
  if (!result.names.length && !hasList) throw new FileFailure("missing file operand (use '-' for stdin)");
  return result;
}

async function* fileBytes(context: CommandContext, name: string, budget: SharedBudget, controller: AbortController,
  maximum: number, limit: "argument" | "sniff", preserveDate = false): AsyncGenerator<Uint8Array> {
  const signal = AbortSignal.any([budget.signal, controller.signal]);
  const fs = context.fs;
  const path = pathOf(context, name);
  const file = await resolveFusePath(fs, path, { signal });
  let handle: FuseFileHandle | undefined;
  let complete = false, failed = false;
  try {
    if (file.attr.type === "file" && fs.openSnapshot) {
      try { handle = await fs.openSnapshot(file.ino, { signal }); }
      catch (error) {
        signal.throwIfAborted();
        if (!(error instanceof FsError) || error.code !== "ENOTSUP") throw error;
      }
    }
    signal.throwIfAborted();
    handle ??= await fs.open(file.ino, { access: "read", ...(file.attr.type === "character" ? { special: "character" } : {}), signal });
    if (preserveDate) {
      if (!fs.setIoFlags) throw new FsError("ENOTSUP", { path, message: "preserving access time requires noatime support" });
      await fs.setIoFlags(file.ino, handle, new Set(["noatime"]), { signal });
      signal.throwIfAborted();
    }
    for (let offset = 0; limit === "argument" || offset < maximum;) {
      signal.throwIfAborted();
      const remaining = Math.min(budget.remainingInputBytes, maximum - offset);
      // Reserve one separate byte to distinguish exact EOF from budget overflow.
      // It is never yielded or classified when the content allowance is exhausted.
      const length = Math.min(offset === 0 ? 16384 : 256 * 1024, budget.limits.maxChunkBytes, remaining || 1);
      await budget.step();
      const bytes = await fs.read(file.ino, handle, BigInt(offset), length, { signal });
      signal.throwIfAborted();
      if (!(bytes instanceof Uint8Array) || bytes.length > length) throw new FsError("EIO", { path, syscall: "read" });
      if (!bytes.length) { complete = true; return; }
      budget.check(bytes.length, budget.remainingInputBytes, "input");
      if (limit === "argument") budget.check(bytes.length, maximum - offset, "argument");
      offset += bytes.length;
      yield bytes;
    }
  } catch (error) { failed = true; throw error; }
  finally {
    if (!complete && !failed) controller.abort(new FsError("EPIPE", { message: "file inspection ended" }));
    try {
      if (handle !== undefined) await fs.release(file.ino, handle).catch(error => {
        if (!failed) { failed = true; throw error; }
      });
    } finally { await file.forget().catch(error => { if (!failed) throw error; }); }
  }
}

async function readNames(context: CommandContext, name: string, budget: SharedBudget, maximum: number, process: (name: string) => Promise<void>): Promise<number> {
  const source = name === "-" ? context.stdin
    : fileBytes(context, name, budget, new AbortController(), maximum, "argument");
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  let pending = "";
  let size = 0;
  for await (const chunk of readBytes(source, budget.signal)) {
    budget.input(chunk.length);
    budget.check(chunk.length, maximum - size, "argument");
    await budget.step(chunk.length + 1);
    size += chunk.length;
    let start = 0;
    while (start < chunk.length) {
      await budget.step();
      const newline = chunk.indexOf(10, start);
      const end = newline < 0 ? chunk.length : newline;
      try { pending += decoder.decode(chunk.subarray(start, end), { stream: newline < 0 }); }
      catch { throw new FileFailure("filename list must contain UTF-8 names"); }
      if (newline >= 0) {
        await process(pending);
        pending = "";
      }
      start = end + 1;
    }
  }
  try { pending += decoder.decode(); }
  catch { throw new FileFailure("filename list must contain UTF-8 names"); }
  if (pending.length) await process(pending);
  return size;
}

async function prefix(source: ByteSource, budget: SharedBudget, signal: AbortSignal, format: Arguments, controller?: AbortController): Promise<{ bytes: Uint8Array; complete: boolean }> {
  const maximum = Math.min(budget.limits.maxSniffBytes, format.parameters.bytes ?? Infinity);
  if (maximum === 0) return { bytes: new Uint8Array(), complete: true };
  const chunks: Uint8Array[] = [];
  let tail = new Uint8Array();
  let used = 0;
  // Check the usual 33-byte prefix first, then 49 bytes for CgBI PNG, WAVE or BMP metadata. Never treat
  // partial text, ZIP/Office or DOS/PE results as definitive.
  let signature = new Uint8Array(49);
  let size = 0;
  let complete = true;
  let conclusive = false;
  try {
    for await (const chunk of readBytes(source, signal)) {
      await budget.step();
      budget.input(chunk.length);
      const remaining = maximum - size;
      const retained = chunk.length <= remaining ? chunk : chunk.subarray(0, remaining);
      if (!format.keepGoing && !format.exclude.has("soft") && size < signature.length) {
        let copied = size;
        for (const length of [33, 49]) {
          if (size >= length) continue;
          const part = retained.subarray(copied - size, length - size);
          await budget.step(part.length);
          signature.set(part, copied);
          copied += part.length;
          if (copied < length) break;
          await budget.step(length);
          const { mime, description } = classify(signature.subarray(0, length), false);
          conclusive = description.startsWith("farbfeld image data,") || description === "SGI image data" || ["image/fits", "image/vnd.radiance", "image/png", "application/pdf", "image/gif", "image/jp2", "image/x-jp2-codestream", "image/webp", "image/x-qoi",
            "image/x-miff", "image/x-tga", "image/x-portable-bitmap", "image/x-portable-greymap", "image/x-portable-pixmap", "image/x-exr", "image/vnd.adobe.photoshop", "video/x-mng"].includes(mime)
            || description === "Microsoft DirectDraw Surface (DDS)" || description === "Sun raster image data"
            || (mime === "image/jpeg" || mime === "image/tiff") && (format.mimeType || format.mimeEncoding || format.apple || format.extension)
            || mime === "image/vnd.microsoft.icon" && (format.mimeType || format.mimeEncoding)
            || (mime === "audio/x-wav" || mime === "image/bmp") && (format.mimeType || format.mimeEncoding || length === 49);
          if (conclusive) { signature = signature.subarray(0, length); break; }
          if (length === 33) {
            await budget.step(8);
            if (mime !== "audio/x-wav" && mime !== "image/bmp" && ![0, 0, 0, 4, 67, 103, 66, 73].every((byte, index) => signature[8 + index] === byte)) {
              signature = signature.subarray(0, 33);
              break;
            }
          }
        }
      }
      if (!conclusive && retained.length) {
        await budget.step(retained.length);
        // Own borrowed bytes before the next read; coalesce short reads into pages.
        if (retained.length > tail.length - used) {
          if (used) chunks.push(tail.subarray(0, used));
          tail = new Uint8Array(size ? Math.max(4096, retained.length) : retained.length);
          used = 0;
        }
        tail.set(retained, used);
        used += retained.length;
        size += retained.length;
      }
      if (conclusive || size === maximum) {
        complete = false;
        controller?.abort(new FsError("EPIPE", { message: "file prefix inspection ended" }));
        break;
      }
    }
  } catch (error) {
    signal.throwIfAborted();
    if (complete || !controller?.signal.aborted || error !== controller.signal.reason) throw error;
  }
  if (conclusive) return { bytes: signature, complete: false };
  await budget.step(size);
  if (!chunks.length) return { bytes: tail, complete };
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  bytes.set(tail.subarray(0, used), offset);
  return { bytes, complete };
}

async function inspect(context: CommandContext, name: string, format: Arguments, budget: SharedBudget, stdinUsed: boolean): Promise<Classification | string> {
  const describe = !format.apple && !format.mimeType && !format.mimeEncoding && !format.extension;
  if (name === "-") {
    const sample = stdinUsed ? { bytes: new Uint8Array(), complete: true }
      : await prefix(context.stdin, budget, budget.signal, format);
    await budget.step(sample.bytes.length);
    const result = classify(sample.bytes, sample.complete, format);
    budget.checkTime();
    return result.mime === "inode/x-empty" ? { ...result, mime: "application/x-empty" } : result;
  }
  const fs = context.fs;
  let path: string;
  let stat: FuseStat;
  try {
    if (!name || name.includes("\0")) throw new FsError(name ? "EINVAL" : "ENOENT", { path: name });
    path = pathOf(context, name);
    stat = await budget.host(() => statFusePath(fs, path, { signal: budget.signal, followFinal: format.follow }));
  } catch (error) {
    budget.signal.throwIfAborted();
    if (!(error instanceof FsError) || (error.code !== "ENOENT" && error.code !== "EACCES")) throw error;
    return `${format.error ? "ERROR: cannot stat" : "cannot open"} \`${await budget.escapeName(name, false, true, format.raw)}' (${error.code === "EACCES" ? "Permission denied" : "No such file or directory"})`;
  }
  if (stat.type === "directory") return { description: "directory", mime: "inode/directory", encoding: "binary" };
  if (stat.type === "character" && !format.specialFiles) return { description: "character special", mime: "inode/chardevice", encoding: "binary" };
  if (stat.type === "symlink") {
    if (format.follow) throw new FsError("ENOTSUP", { path, message: "followed stat returned a symbolic link" });
    const target = await budget.host(() => readlinkFusePath(fs, path, { signal: budget.signal }));
    const rendered = target === undefined ? undefined : await budget.escapeName(target, true, describe, format.raw);
    let broken = false;
    if (describe) {
      try {
        await budget.host(() => statFusePath(fs, path, { signal: budget.signal, followFinal: true }));
      } catch (error) {
        budget.signal.throwIfAborted();
        if (!(error instanceof FsError) || error.code !== "ENOENT") throw error;
        broken = true;
      }
    }
    return { description: rendered === undefined || !describe ? "symbolic link" : `${broken ? "broken " : ""}symbolic link to ${rendered}`, mime: "inode/symlink", encoding: "binary" };
  }
  if (stat.type !== "file" && stat.type !== "character") throw new FsError("ENOTSUP", { path, message: "unsupported filesystem entry type" });
  let sample: { bytes: Uint8Array; complete: boolean };
  const inputBytes = budget.inputBytes;
  const controller = new AbortController();
  try {
    sample = await prefix(fileBytes(context, name, budget, controller, Math.min(budget.limits.maxSniffBytes, format.parameters.bytes ?? Infinity), "sniff", format.preserveDate), budget, budget.signal, format, controller);
  } catch (error) {
    budget.signal.throwIfAborted();
    if (stat.type !== "file" || !(error instanceof FsError) || error.code !== "EACCES" || budget.inputBytes !== inputBytes || controller.signal.aborted) throw error;
    if (format.error) return "ERROR: cannot read (Permission denied)";
    return `${(stat.mode ?? 0) & 0o222 ? "writable, " : ""}${(stat.mode ?? 0) & 0o111 ? "executable, " : ""}regular file, no read permission`;
  } finally { controller.abort(new FsError("EPIPE", { message: "file prefix inspection ended" })); }
  await budget.step(sample.bytes.length);
  const result = classify(sample.bytes, sample.complete, format);
  budget.checkTime();
  return result;
}

function render(detected: Classification, format: Pick<Arguments, "apple" | "mimeType" | "mimeEncoding">): string {
  if (format.apple) {
    const code = detected.mime === "image/gif" ? "8BIMGIFf" : "UNKNUNKN";
    return format.mimeEncoding ? `${code}; charset=${detected.encoding}` : code;
  }
  return format.mimeType && format.mimeEncoding ? `${detected.mime}; charset=${detected.encoding}`
    : format.mimeType ? detected.mime : format.mimeEncoding ? detected.encoding : detected.description;
}

export function createFileCommand(options: FileCommandsOptions = {}): CommandDefinition {
  const limits = settings(options);
  return { name: "file", description: `Bounded content classification (${profile})`, async execute(context) {
    context.signal.throwIfAborted();
    const budget = new SharedBudget(context, limits);
    let writing = false;
    try {
      let failed = false;
      const process = async (names: string[], format: Arguments): Promise<void> => {
        let groupWidth = 0;
        const entries = names.map(name => ({ name, label: "", width: 0 }));
        for (const entry of entries) {
          await budget.step();
          if (format.brief || !entry.name) continue;
          entry.label = await budget.escapeName(entry.name, false, true, format.raw);
          entry.width = filenameWidth(entry.label);
          groupWidth = Math.max(groupWidth, entry.width);
        }
        for (const { name, label: escaped, width } of entries) {
          await budget.step();
          let detected: Classification | string;
          try { detected = await inspect(context, name, format, budget, format.stdinUsed); }
          catch (error) {
            budget.signal.throwIfAborted();
            if (!(error instanceof FsError)) throw error;
            failed = true;
            const label = await budget.escapeName(name);
            const message = await budget.escapeName(error.message, true);
            writing = true;
            await budget.output(context.stderr, `file: ${label}: ${message}\n`);
            writing = false;
            continue;
          } finally { if (name === "-") format.stdinUsed = true; }
          if (format.error && typeof detected === "string") failed = true;
          let content = typeof detected === "string" ? detected : format.extension ? (detected.mime === "image/png" ? "png" : "???") : render(detected, format);
          if (!format.raw) content = content.replaceAll("\n", "\\012");
          const label = format.brief || (!name && groupWidth === 0) ? "" : `${name === "-" ? "/dev/stdin" : escaped}${format.print0 ? "\0" : ""}${format.print0 >= 2 ? "" : `${format.separator}${" ".repeat((format.noPad ? 0 : groupWidth - width) + 1)}`}`;
          writing = true;
          await budget.output(context.stdout, `${label}${content}${format.print0 >= 2 ? "\0" : "\n"}`);
          writing = false;
        }
      };
      const args = await parse(context, budget, process);
      if (args.action) {
        writing = true;
        await budget.output(context.stdout, args.action === "help" ? help : `file (${profile})\n`);
        return { exitCode: 0 };
      }
      await process(args.names, args);
      return { exitCode: failed ? 1 : 0 };
    } catch (error) {
      context.signal.throwIfAborted();
      budget.signal.throwIfAborted();
      if (writing && !(error instanceof FileLimitError)) throw error;
      if (!(error instanceof FileFailure) && !(error instanceof FsError)) throw error;
      let limited = error instanceof FileLimitError;
      let message: string;
      if (error instanceof FileLimitError) message = limitMessage(error);
      else {
        try { message = await budget.escapeName(error.message, true); }
        catch (failure) {
          budget.signal.throwIfAborted();
          if (!(failure instanceof FileLimitError)) throw failure;
          limited = true;
          message = limitMessage(failure);
        }
      }
      if (!limited) {
        try { await budget.output(context.stderr, `file: ${message}\n`); return { exitCode: error instanceof FsError ? 1 : 2 }; }
        catch (failure) {
          budget.signal.throwIfAborted();
          if (!(failure instanceof FileLimitError)) throw failure;
          message = limitMessage(failure);
        }
      }
      await budget.failure(`file: ${message}\n`);
      return { exitCode: 1 };
    } finally { budget.dispose(); }
  } };
}

export function createFileCommands(options: FileCommandsOptions = {}): readonly CommandDefinition[] {
  return [registerDefaultExecutor(createFileCommand(options), options)];
}

export function fileCommands(options: FileCommandsOptions = {}): VirtualShellPlugin {
  const commands = createFileCommands(options);
  return { name: "file-commands", setup(host) {
    if (!options.replace) for (const command of commands) {
      if (host.commands.has(command.name)) throw new Error(`Command already registered: ${command.name}`);
    }
    for (const command of commands) host.commands.register(command, { replace: options.replace ?? false });
  } };
}

export function evalSyncFile(
  inBytes: Uint8Array | undefined,
  opArgs: readonly string[],
  readFileSync?: (path: string) => Uint8Array | undefined,
  statTypeSync?: (path: string, follow?: boolean) => "file" | "directory" | "symlink" | "missing" | undefined,
): string | undefined {
  let brief = false;
  let follow = false;
  let apple = false;
  let mimeType = false;
  let mimeEncoding = false;
  let extension = false;
  let print0 = 0;
  let separator = ":";
  let options = true;
  let stdinUsed = false;
  let hasFilesFrom = false;
  const names: string[] = [];
  for (let i = 0; i < opArgs.length; i++) {
    const arg = opArgs[i]!;
    if (options && arg === "--") { options = false; continue; }
    if (!options || !arg.startsWith("-") || arg === "-") {
      if (hasFilesFrom || !arg || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(arg)) return undefined;
      names.push(arg);
      continue;
    }
    const long = arg.startsWith("--");
    const eq = long ? arg.indexOf("=") : -1;
    const flags = long ? [resolveLongOption(eq < 0 ? arg : arg.slice(0, eq))] : Array.from(arg.slice(1), f => `-${f}`);
    for (let p = 0; p < flags.length; p++) {
      const flag = flags[p]!;
      if (flag === "-F" || flag === "--separator" || flag === "-f" || flag === "--files-from") {
        const attached = long ? (eq < 0 ? undefined : arg.slice(eq + 1)) : (p + 1 < flags.length ? arg.slice(p + 2) : undefined);
        const val = attached ?? opArgs[++i];
        if (val === undefined || /[\x00-\x1f\x7f]/.test(val)) return undefined;
        if (flag === "-F" || flag === "--separator") {
          // The supported single filename list keeps the separator active at -f.
          if (!hasFilesFrom) separator = val;
        } else {
          if (hasFilesFrom || names.length > 0) return undefined;
          hasFilesFrom = true;
          const listBytes = val === "-" ? (stdinUsed ? new Uint8Array(0) : inBytes) : readFileSync?.(val);
          if (val === "-") stdinUsed = true;
          if (!listBytes || listBytes.byteLength > 16384 || listBytes.includes(0)) return undefined;
          let listText: string;
          try {
            listText = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(listBytes);
          } catch {
            return undefined;
          }
          const fromLines = listText.endsWith("\n") ? listText.slice(0, -1).split("\n") : (listText.length === 0 ? [] : listText.split("\n"));
          for (const fn of fromLines) {
            if (!fn || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(fn)) return undefined;
            names.push(fn);
          }
        }
        break;
      }
      if (long && eq >= 0) return undefined;
      if (hasFilesFrom) return undefined;
      switch (flag) {
        case "-b": case "--brief": brief = true; break;
        case "-L": case "--dereference": follow = true; break;
        case "-h": case "--no-dereference": follow = false; break;
        case "-i": case "--mime": mimeType = mimeEncoding = true; break;
        case "--apple": apple = true; break;
        case "--mime-type": mimeType = true; break;
        case "--mime-encoding": mimeEncoding = true; break;
        case "--extension": extension = true; break;
        case "-0": case "--print0": print0 = Math.min(2, print0 + 1); break;
        default: return undefined;
      }
    }
  }
  if (names.length === 0 || print0 > 0) return undefined;
  const outLines: string[] = [];
  let width = 0;
  for (const name of names) width = Math.max(width, filenameWidth(name));
  for (const name of names) {
    let detected: Classification;
    if (name === "-") {
      if (stdinUsed) {
        detected = classify(new Uint8Array(), true);
      } else {
        if (!inBytes || inBytes.byteLength > 16384) return undefined;
        stdinUsed = true;
        detected = classify(inBytes, true);
      }
      if (detected.mime === "inode/x-empty") detected = { ...detected, mime: "application/x-empty" };
    } else {
      const st = statTypeSync?.(name, follow);
      if (st === "symlink") return undefined;
      if (st === "directory") {
        detected = { description: "directory", mime: "inode/directory", encoding: "binary" };
      } else {
        if (!readFileSync) return undefined;
        const fBytes = readFileSync(name);
        if (!fBytes || fBytes.byteLength > 16384) return undefined;
        detected = classify(fBytes, true);
      }
    }
    const content = extension ? (detected.mime === "image/png" ? "png" : "???") : render(detected, { apple, mimeType, mimeEncoding });
    const label = brief ? "" : `${name === "-" ? "/dev/stdin" : name}${print0 ? "\0" : ""}${print0 >= 2 ? "" : `${separator}${" ".repeat(width - filenameWidth(name) + 1)}`}`;
    outLines.push(`${label}${content}${print0 >= 2 ? "\0" : "\n"}`);
  }
  return outLines.join("");
}

import { syncCommandEvaluators } from "safe-bash-contracts/runtime-control";
syncCommandEvaluators.evalSyncFile = evalSyncFile;
