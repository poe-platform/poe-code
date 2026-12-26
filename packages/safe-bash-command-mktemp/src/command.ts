const mktempEncoder = new TextEncoder();
import { BytePath } from "@poe-code/safe-fs/core";
import { creationUmask } from "safe-bash-contracts/runtime-control";
import { randomInteger } from "safe-bash-metadata-engine/random";
import { FsError, getCommandArguments, type CommandArguments } from "safe-bash-contracts";
import { getEnvironmentValue, shellValueBytes } from "safe-bash-contracts/value";
import { codeOf, concatenate, diagnostic, pathOf, UsageError } from "safe-bash-io-engine/internal";
import { mkdirFusePath, removeFusePath, rmdirFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { metadataCommand, settings, type MetadataCommandsOptions } from "safe-bash-metadata-engine";

function parse(values: CommandArguments, posixlyCorrect: boolean) {
  const args = values.args;
  let directory = false;
  let dryRun = false;
  let quiet = false;
  let useTmpdir = false;
  let deprecatedTmpdir = false;
  let tmpdir: Uint8Array | undefined;
  let suffix: Uint8Array | undefined;
  let literal = false;
  const operands: Uint8Array[] = [];
  for (let index = 0; index < args.length; index++) {
    let argument = args[index]!;
    const bytes = values.bytes(index)!;
    if (!literal && argument.startsWith("--") && argument !== "--") {
      const equal = argument.indexOf("=");
      const spelling = equal < 0 ? argument : argument.slice(0, equal);
      const matches = ["--directory", "--dry-run", "--quiet", "--tmpdir", "--suffix", "--help", "--version"]
        .filter(option => option.startsWith(spelling));
      if (matches.length > 1) throw new UsageError(`option '${argument}' is ambiguous; possibilities: ${matches.map(option => `'${option}'`).join(" ")}`);
      if (matches.length === 1) argument = matches[0]! + (equal < 0 ? "" : argument.slice(equal));
    }
    if (literal || argument === "-" || !argument.startsWith("-")) {
      operands.push(bytes);
      literal ||= posixlyCorrect;
    } else if (argument === "--") literal = true;
    else if (argument === "--directory") directory = true;
    else if (argument === "--dry-run") dryRun = true;
    else if (argument === "--quiet") quiet = true;
    else if (argument === "--tmpdir" || argument.startsWith("--tmpdir=")) {
      useTmpdir = true;
      tmpdir = argument.includes("=") ? bytes.subarray(bytes.indexOf(61) + 1) : new Uint8Array();
    } else if (argument === "--suffix" || argument.startsWith("--suffix=")) {
      suffix = argument.includes("=") ? bytes.subarray(bytes.indexOf(61) + 1) : values.bytes(++index);
      if (suffix === undefined) throw new UsageError("--suffix requires an argument");
    } else if (!argument.startsWith("--")) {
      for (let offset = 1; offset < argument.length; offset++) {
        const option = argument[offset];
        if (option === "d") directory = true;
        else if (option === "u") dryRun = true;
        else if (option === "q") quiet = true;
        else if (option === "t") { useTmpdir = true; deprecatedTmpdir = true; }
        else if (option === "p") {
          tmpdir = offset + 1 < bytes.length ? bytes.subarray(offset + 1) : values.bytes(++index);
          if (tmpdir === undefined) throw new UsageError("-p requires an argument");
          useTmpdir = true;
          break;
        } else throw new UsageError(`unrecognized option '${argument}'`);
      }
    } else throw new UsageError(`unrecognized option '${argument}'`);
  }
  if (operands.length > 1) throw new UsageError("too many templates");
  let template = operands[0] ?? mktempEncoder.encode("tmp.XXXXXXXXXX");
  if (deprecatedTmpdir && !template.some((byte, index) => byte === 88 && template[index + 1] === 88 && template[index + 2] === 88)) {
    template = concatenate([template, mktempEncoder.encode(".XXXXXXXXXX")]);
  }
  if (operands.length === 0) useTmpdir = true;
  if (template.includes(0) || suffix?.includes(0)) throw new FsError("EINVAL", { syscall: "resolve", message: "paths must not contain NUL bytes" });
  if (deprecatedTmpdir && template.includes(47)) throw new UsageError("template contains directory separator");
  if (suffix?.includes(47) || suffix !== undefined && template.at(-1) !== 88) throw new UsageError("suffix requires a template ending in X and cannot contain '/'");
  const name = template.subarray(template.lastIndexOf(47) + 1);
  const end = name.lastIndexOf(88) + 1;
  let start = end;
  while (start > 0 && name[start - 1] === 88) start--;
  if (end - start < 3) throw new UsageError("template must contain at least three consecutive X characters in its last component");
  if (useTmpdir && template[0] === 47) throw new UsageError("template must be relative with --tmpdir/-p");
  const tail = suffix ?? name.subarray(end);
  return { directory, dryRun, quiet, useTmpdir, deprecatedTmpdir, tmpdir, prefix: template.subarray(0, template.length - name.length + start), count: end - start, tail };
}

const alphabet = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";

function sampleTemplateChars(count: number): Uint8Array {
  const out = new Uint8Array(count);
  for (let index = 0; index < count; index++) out[index] = alphabet.charCodeAt(randomInteger(alphabet.length));
  return out;
}

export function createMktempCommand(configuration: MetadataCommandsOptions = {}) {
  const configured = settings(configuration);
  const configuredUmask = configuration.umask === undefined ? undefined : configured.umask;
  return metadataCommand("mktemp", async (context, budget) => {
    const parsed = parse(getCommandArguments(context), context.env.POSIXLY_CORRECT !== undefined);
    const envTmpdir = shellValueBytes(getEnvironmentValue(context.env, "TMPDIR") ?? "");
    const parent = parsed.deprecatedTmpdir && envTmpdir.length ? envTmpdir
      : parsed.tmpdir?.length ? parsed.tmpdir : envTmpdir.length ? envTmpdir : mktempEncoder.encode("/tmp");
    if (parent.includes(0)) throw new FsError("EINVAL", { syscall: "resolve", message: "paths must not contain NUL bytes" });
    let parentEnd = parent.length;
    while (parentEnd && parent[parentEnd - 1] === 47) parentEnd--;
    try {
      pathOf(context, "/");
      const cwd = mktempEncoder.encode(`${context.cwd.replace(/\/$/u, "")}/`);
      for (let attempt = 0; attempt < configured.limits.maxAttempts; attempt++) {
        await budget.step();
        const random = sampleTemplateChars(parsed.count);
        const generated = concatenate([parsed.prefix, random, parsed.tail]);
        const display = parsed.useTmpdir ? concatenate([parent.subarray(0, parentEnd), Uint8Array.of(47), generated]) : generated;
        const absolute = display[0] === 47 ? display : concatenate([cwd, display]);
        const path = new BytePath(absolute);
        if (display.byteLength + 1 > configured.limits.maxOutputBytes) throw new FsError("EFBIG", { message: "temporary pathname output exceeds limit" });
        if (parsed.dryRun) {
          try { await statFusePath(context.fs, path, { signal: context.signal, followFinal: false }); continue; }
          catch (error) {
            context.signal.throwIfAborted();
            if (codeOf(error) !== "ENOENT") throw error;
          }
        } else {
          if (parsed.useTmpdir && !parsed.tmpdir?.length && !envTmpdir.length) {
            try { await statFusePath(context.fs, "/tmp", { signal: context.signal }); }
            catch (error) {
              context.signal.throwIfAborted();
              if (codeOf(error) !== "ENOENT") throw error;
              if ((await statFusePath(context.fs, "/", { signal: context.signal })).permissions !== true) {
                throw new FsError("ENOTSUP", { message: "private temporary creation requires declared permission support" });
              }
              await mkdirFusePath(context.fs, "/tmp", { recursive: true, mode: 0o777, signal: context.signal });
            }
          }
          const parentPath = new BytePath(absolute.subarray(0, Math.max(1, absolute.lastIndexOf(47))));
          if ((await statFusePath(context.fs, parentPath, { signal: context.signal })).permissions !== true) {
            throw new FsError("ENOTSUP", { message: "private temporary creation requires declared permission support" });
          }
          try {
            const mask: unknown = configuredUmask ?? Reflect.get(context.fs, creationUmask);
            const activeUmask = typeof mask === "number" ? mask : configured.umask;
            const mode = (parsed.directory ? 0o700 : 0o600) & ~activeUmask;
            if (parsed.directory) await mkdirFusePath(context.fs, path, { mode, recursive: false, signal: context.signal });
            else await writeFuseFile(context.fs, path, new Uint8Array(), { mode, flag: "wx", signal: context.signal });
          } catch (error) {
            context.signal.throwIfAborted();
            if (codeOf(error) !== "EEXIST") throw error;
            continue;
          }
        }
        try { await budget.output(concatenate([display, Uint8Array.of(10)])); }
        catch (error) {
          if (!parsed.dryRun) {
            // Output cancellation must not cancel rollback, but a stuck filesystem
            // must not keep the invocation alive indefinitely either.
            const cleanup = new AbortController();
            let timer: ReturnType<typeof setTimeout>;
            const deadline = new Promise<void>(resolve => {
              timer = setTimeout(() => { cleanup.abort(); resolve(); }, 1000);
            });
            try {
              await Promise.race([
                parsed.directory
                  ? rmdirFusePath(context.fs, path, { signal: cleanup.signal })
                  : removeFusePath(context.fs, path, { signal: cleanup.signal }),
                deadline,
              ]);
            } catch { /* Preserve the pathname output error if cleanup also fails. */ }
            finally { clearTimeout(timer!); }
          }
          throw error;
        }
        return { exitCode: 0 };
      }
      throw new FsError("EEXIST", { syscall: "mktemp", message: "temporary name collision limit exceeded" });
    } catch (error) {
      context.signal.throwIfAborted();
      if (!parsed.quiet) await diagnostic(context, error);
      return { exitCode: 1 };
    }
  }, configured.limits);
}
