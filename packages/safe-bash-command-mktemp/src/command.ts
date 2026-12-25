const mktempEncoder = new TextEncoder();
import { creationUmask } from "safe-bash-contracts/runtime-control";
import { randomInteger } from "safe-bash-metadata-engine/random";
import { dirname, FsError, validatePath } from "safe-bash-contracts";
import { codeOf, diagnostic, pathOf, UsageError } from "safe-bash-io-engine/internal";
import { mkdirFusePath, removeFusePath, rmdirFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { metadataCommand, settings, type MetadataCommandsOptions } from "safe-bash-metadata-engine";

function parse(args: readonly string[], posixlyCorrect: boolean) {
  let directory = false;
  let dryRun = false;
  let quiet = false;
  let useTmpdir = false;
  let deprecatedTmpdir = false;
  let tmpdir: string | undefined;
  let suffix: string | undefined;
  let literal = false;
  const operands: string[] = [];
  for (let index = 0; index < args.length; index++) {
    let argument = args[index]!;
    if (!literal && argument.startsWith("--") && argument !== "--") {
      const equal = argument.indexOf("=");
      const spelling = equal < 0 ? argument : argument.slice(0, equal);
      const matches = ["--directory", "--dry-run", "--quiet", "--tmpdir", "--suffix", "--help", "--version"]
        .filter(option => option.startsWith(spelling));
      if (matches.length > 1) throw new UsageError(`option '${argument}' is ambiguous; possibilities: ${matches.map(option => `'${option}'`).join(" ")}`);
      if (matches.length === 1) argument = matches[0]! + (equal < 0 ? "" : argument.slice(equal));
    }
    if (literal || argument === "-" || !argument.startsWith("-")) {
      operands.push(argument);
      literal ||= posixlyCorrect;
    } else if (argument === "--") literal = true;
    else if (argument === "--directory") directory = true;
    else if (argument === "--dry-run") dryRun = true;
    else if (argument === "--quiet") quiet = true;
    else if (argument === "--tmpdir" || argument.startsWith("--tmpdir=")) {
      useTmpdir = true;
      tmpdir = argument.includes("=") ? argument.slice(argument.indexOf("=") + 1) : "";
    } else if (argument === "--suffix" || argument.startsWith("--suffix=")) {
      suffix = argument.includes("=") ? argument.slice(argument.indexOf("=") + 1) : args[++index];
      if (suffix === undefined) throw new UsageError("--suffix requires an argument");
    } else if (!argument.startsWith("--")) {
      for (let offset = 1; offset < argument.length; offset++) {
        const option = argument[offset];
        if (option === "d") directory = true;
        else if (option === "u") dryRun = true;
        else if (option === "q") quiet = true;
        else if (option === "t") { useTmpdir = true; deprecatedTmpdir = true; }
        else if (option === "p") {
          tmpdir = argument.slice(offset + 1) || args[++index];
          if (tmpdir === undefined) throw new UsageError("-p requires an argument");
          useTmpdir = true;
          break;
        } else throw new UsageError(`unrecognized option '${argument}'`);
      }
    } else throw new UsageError(`unrecognized option '${argument}'`);
  }
  if (operands.length > 1) throw new UsageError("too many templates");
  let template = operands[0] ?? "tmp.XXXXXXXXXX";
  if (deprecatedTmpdir && !template.includes("XXX")) template += ".XXXXXXXXXX";
  if (operands.length === 0) useTmpdir = true;
  validatePath(template);
  if (deprecatedTmpdir && template.includes("/")) throw new UsageError("template contains directory separator");
  validatePath(suffix ?? "");
  if (suffix?.includes("/") || suffix !== undefined && !template.endsWith("X")) throw new UsageError("suffix requires a template ending in X and cannot contain '/'");
  const name = template.slice(template.lastIndexOf("/") + 1);
  const end = name.lastIndexOf("X") + 1;
  let start = end;
  while (start > 0 && name[start - 1] === "X") start--;
  if (end - start < 3) throw new UsageError("template must contain at least three consecutive X characters in its last component");
  if (useTmpdir && template.startsWith("/")) throw new UsageError("template must be relative with --tmpdir/-p");
  const tail = suffix ?? name.slice(end);
  return { directory, dryRun, quiet, useTmpdir, deprecatedTmpdir, tmpdir, template, prefix: template.slice(0, template.length - name.length + start), count: end - start, tail };
}

const alphabet = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";

function sampleTemplateChars(count: number): string {
  let out = "";
  for (let index = 0; index < count; index++) out += alphabet[randomInteger(alphabet.length)];
  return out;
}

export function createMktempCommand(configuration: MetadataCommandsOptions = {}) {
  const configured = settings(configuration);
  const configuredUmask = configuration.umask === undefined ? undefined : configured.umask;
  return metadataCommand("mktemp", async (context, budget) => {
    const parsed = parse(context.args, context.env.POSIXLY_CORRECT !== undefined);
    const parent = (parsed.deprecatedTmpdir && context.env.TMPDIR) || parsed.tmpdir || context.env.TMPDIR || "/tmp";
    validatePath(parent);
    try {
      for (let attempt = 0; attempt < configured.limits.maxAttempts; attempt++) {
        await budget.step();
        const random = sampleTemplateChars(parsed.count);
        const generated = `${parsed.prefix}${random}${parsed.tail}`;
        const display = parsed.useTmpdir ? `${parent.replace(/\/+$/u, "")}/${generated}` : generated;
        const path = pathOf(context, display);
        if (mktempEncoder.encode(display).byteLength + 1 > configured.limits.maxOutputBytes) throw new FsError("EFBIG", { message: "temporary pathname output exceeds limit" });
        if (parsed.dryRun) {
          try { await statFusePath(context.fs, path, { signal: context.signal, followFinal: false }); continue; }
          catch (error) {
            context.signal.throwIfAborted();
            if (codeOf(error) !== "ENOENT") throw error;
          }
        } else {
          if (parsed.useTmpdir && parent === "/tmp" && !parsed.tmpdir && !context.env.TMPDIR) {
            try { await statFusePath(context.fs, parent, { signal: context.signal }); }
            catch (error) {
              context.signal.throwIfAborted();
              if (codeOf(error) !== "ENOENT") throw error;
              if ((await statFusePath(context.fs, dirname(parent), { signal: context.signal })).permissions !== true) {
                throw new FsError("ENOTSUP", { message: "private temporary creation requires declared permission support" });
              }
              await mkdirFusePath(context.fs, parent, { recursive: true, mode: 0o777, signal: context.signal });
            }
          }
          if ((await statFusePath(context.fs, dirname(path), { signal: context.signal })).permissions !== true) {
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
        try { await budget.output(`${display}\n`); }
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
