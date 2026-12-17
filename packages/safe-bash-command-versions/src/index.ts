import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createDiffCommand } from "safe-bash-command-diff";
import { createCommandArguments, getCommandArguments, normalizePath, toByteSource, writeText, type CommandDefinition, type VirtualShellPlugin } from "safe-bash-contracts";
import type { VersionsCommandsOptions, VersionsLimits } from "./types.js";
export type { VersionChange, VersionInfo, VersionLogEntry, VersionsBackend, VersionsCommandsOptions, VersionsLimits, VersionsLogOptions } from "./types.js";

const help = "Usage: versions log [-l N] [-v] [path]\n"
  + "       versions cat -r N path\n"
  + "       versions info path\n"
  + "       versions diff {-r N | -r N:M | -c N} path\n"
  + "       versions restore -r N path\n";

function positiveInteger(value: string | undefined): number {
  if (!value || [...value].some(character => character < "0" || character > "9")) throw new Error("expected a positive revision or limit");
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 1) throw new Error("expected a positive safe integer revision or limit");
  return number;
}

function parse(args: readonly string[], maxEntries: number) {
  const [command, ...raw] = args;
  if (!command || !["log", "cat", "info", "diff", "restore"].includes(command)) throw new Error(help.trimEnd());
  let revision: number | undefined, endRevision: number | undefined, change: number | undefined;
  let limit = maxEntries, verbose = false, endOfOptions = false;
  const paths: string[] = [];
  for (let index = 0; index < raw.length; index++) {
    const arg = raw[index]!;
    if (!endOfOptions && arg === "--") { endOfOptions = true; continue; }
    if (endOfOptions || !arg.startsWith("-") || arg === "-") { paths.push(arg); continue; }
    if (command === "log" && arg === "-v") { verbose = true; continue; }
    const flag = arg.slice(0, 2);
    if (!["-r", "-c", "-l"].includes(flag)) throw new Error(`unrecognized option '${arg}'`);
    const value = arg.length === 2 ? raw[++index] : arg.slice(2);
    if (flag === "-l" && command === "log") limit = positiveInteger(value);
    else if (flag === "-c" && command === "diff" && change === undefined) change = positiveInteger(value);
    else if (flag === "-r" && ["cat", "diff", "restore"].includes(command) && revision === undefined) {
      const range = value?.split(":") ?? [];
      if (range.length > (command === "diff" ? 2 : 1)) throw new Error("invalid revision range");
      revision = positiveInteger(range[0]);
      if (range.length === 2) endRevision = positiveInteger(range[1]);
    } else throw new Error(`invalid option '${arg}' for ${command}`);
  }
  if (limit > maxEntries) throw new Error("log limit exceeds entry limit");
  if (paths.length > 1 || (command !== "log" && paths.length !== 1)) throw new Error(`expected ${command === "log" ? "at most one" : "one"} path`);
  if (["cat", "restore"].includes(command) && revision === undefined || command === "diff" && (revision === undefined) === (change === undefined)) throw new Error("expected exactly one revision selection");
  const path = paths[0] ?? ".";
  if (!path || path.includes("\0")) throw new Error("invalid path");
  return { command, revision, endRevision, change, limit, verbose, path };
}

export function createVersionsCommand(options: VersionsCommandsOptions = {}): CommandDefinition {
  const limits: VersionsLimits = { maxEntries: 1000, maxInputBytes: 16 * 1024 * 1024,
    maxOutputBytes: 16 * 1024 * 1024, maxLines: 100000, maxWork: 10000000,
    maxMatrixCells: 1000000, ...options.limits };
  for (const value of Object.values(limits)) if (!Number.isSafeInteger(value) || value < 1) throw new RangeError("invalid versions limit");
  return { name: "versions", async execute(context) {
    let outputBytes = 0, inputBytes = 0;
    const write = async (bytes: Uint8Array) => {
      context.signal.throwIfAborted();
      outputBytes += bytes.byteLength;
      if (outputBytes > limits.maxOutputBytes) throw new Error("output byte limit exceeded");
      await context.stdout.write(bytes);
    };
    const output = async (text: string) => {
      // Reject oversized strings before allocating their UTF-8 representation.
      if (text.length > limits.maxOutputBytes - outputBytes) throw new Error("output byte limit exceeded");
      await write(new TextEncoder().encode(text));
    };
    try {
      context.signal.throwIfAborted();
      const args = getCommandArguments(context).args;
      if (args.length === 1 && (args[0] === "--help" || args[0] === "-h")) { await output(help); return { exitCode: 0 }; }
      const parsed = parse(args, limits.maxEntries);
      const backend = options.backend;
      if (!backend) throw new Error("filesystem version history is unavailable; supply a versions backend");
      const path = normalizePath(parsed.path.startsWith("/") ? parsed.path : `${context.cwd}/${parsed.path}`);
      const maxInput = Math.min(limits.maxInputBytes, context.inputBudget?.maxBytes ?? Infinity);
      const read = async (revision: number | undefined) => {
        context.signal.throwIfAborted();
        const remaining = maxInput - inputBytes;
        const bytes = await backend.read(path, revision, remaining, context);
        context.signal.throwIfAborted();
        if (bytes.byteLength > remaining) throw new Error("input byte limit exceeded");
        inputBytes += bytes.byteLength;
        context.inputBudget?.check(inputBytes);
        return bytes;
      };
      if (parsed.command === "log") {
        let count = 0;
        for await (const entry of backend.log(path, { limit: parsed.limit, verbose: parsed.verbose, maxOutputBytes: limits.maxOutputBytes }, context)) {
          context.signal.throwIfAborted();
          await output(`------------------------------------------------------------------------\nr${entry.revision} | ${entry.author ?? ""} | ${entry.date}\n`);
          if (parsed.verbose && entry.changes) {
            if (entry.changes.length > limits.maxEntries) throw new Error("changed paths exceed entry limit");
            await output("Changed paths:\n");
            for (const change of entry.changes) await output(`   ${change.action} ${change.path}\n`);
          }
          if (entry.message) await output(`\n${entry.message}\n`);
          if (++count >= parsed.limit) break;
        }
        if (count) await output("------------------------------------------------------------------------\n");
      } else if (parsed.command === "cat") {
        await write(await read(parsed.revision));
      } else if (parsed.command === "info" || parsed.command === "restore") {
        const info = await backend.info(path, context);
        context.signal.throwIfAborted();
        if (parsed.command === "info") {
          await output(`Path: ${info.path}\nNode Kind: ${info.kind}\nRevision: ${info.revision}\nLast Changed Date: ${info.date}\n`);
          if (info.size !== undefined) await output(`Size: ${info.size}\n`);
        } else {
          if (info.kind !== "file") throw new Error("restore requires a file");
          if (!info.currentVersion) throw new Error("restore requires a current version guard");
          await backend.restore(path, parsed.revision!, info.currentVersion, maxInput, context);
          context.signal.throwIfAborted();
        }
      } else {
        let leftRevision = parsed.revision, rightRevision = parsed.endRevision;
        if (parsed.change !== undefined) {
          rightRevision = parsed.change;
          for await (const previous of backend.log(path, { limit: 1, verbose: false, beforeRevision: parsed.change, maxOutputBytes: limits.maxOutputBytes }, context)) {
            context.signal.throwIfAborted();
            if (!Number.isSafeInteger(previous.revision) || previous.revision < 1 || previous.revision >= parsed.change) throw new Error("invalid previous file revision");
            leftRevision = previous.revision;
            break;
          }
        }
        const left = leftRevision === undefined ? new Uint8Array() : await read(leftRevision);
        const right = await read(rightRevision);
        const fs = createMemoryFuseFileSystem();
        try {
          await writeFuseFile(fs, "/before", left, { signal: context.signal });
          await writeFuseFile(fs, "/after", right, { signal: context.signal });
          const values = createCommandArguments(["-u", "--label", `${path} (revision ${leftRevision ?? 0})`,
            "--label", `${path} (${rightRevision === undefined ? "working copy" : `revision ${rightRevision}`})`, "/before", "/after"]);
          const result = await createDiffCommand({ maxInputBytes: maxInput, maxOutputBytes: limits.maxOutputBytes,
            maxLines: limits.maxLines, maxWork: limits.maxWork, maxMatrixCells: limits.maxMatrixCells,
          }).execute({ ...context, command: "diff", args: values.args, argumentValues: values, fs, cwd: "/", env: {},
            stdin: toByteSource(""), stdout: { write },
          });
          // SVN diff succeeds whether or not the contents differ.
          if (result.exitCode > 1) return { exitCode: 1 };
        } finally { await fs.destroy(); }
      }
      context.signal.throwIfAborted();
      return { exitCode: 0 };
    } catch (error) {
      context.signal.throwIfAborted();
      await writeText(context.stderr, `versions: ${(error instanceof Error ? error.message : "operation failed").slice(0, 1000)}\n`);
      return { exitCode: 1 };
    }
  } };
}

export function createVersionsCommands(options: VersionsCommandsOptions = {}): readonly CommandDefinition[] {
  return [createVersionsCommand(options)];
}

export function versionsCommands(options: VersionsCommandsOptions = {}): VirtualShellPlugin {
  const commands = createVersionsCommands(options);
  return { name: "versions-commands", setup(host) {
    if (!options.replace && host.commands.has("versions")) throw new Error("Command already registered: versions");
    for (const command of commands) host.commands.register(command, { replace: options.replace ?? false });
  } };
}
