import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createDiffCommand } from "safe-bash-command-diff";
import { createCommandArguments, getCommandArguments, normalizePath, toByteSource, writeText, type CommandDefinition, type VirtualShellPlugin } from "safe-bash-contracts";
import { escapeText } from "safe-bash-contracts/escaping";
import type { VersionsCommandsOptions, VersionsLimits } from "./types.js";
export type { VersionChange, VersionInfo, VersionLogEntry, VersionsBackend, VersionsCommandsOptions, VersionsLimits, VersionsLogOptions } from "./types.js";

const help = "Usage: versions log [-l N] [-v] [path]\n"
  + "       versions cat -r N path\n"
  + "       versions info path\n"
  + "       versions diff {-r N | -r N:M | -c N} path\n"
  + "       versions restore -r N path\n";

function positiveInteger(value: string | undefined): number {
  if (!value) throw new Error("expected a positive revision or limit");
  for (let index = 0; index < value.length; index++) {
    const character = value.charCodeAt(index);
    if (character < 48 || character > 57) throw new Error("expected a positive revision or limit");
  }
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 1) throw new Error("expected a positive safe integer revision or limit");
  return number;
}

function validateRevision(revision: number): void {
  if (!Number.isSafeInteger(revision) || revision < 1) throw new Error("invalid backend revision");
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
      const range = value?.split(":", 3) ?? [];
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
    maxOutputBytes: 16 * 1024 * 1024, maxLines: 100000, maxWork: 100000000,
    maxMatrixCells: 16000000, ...options.limits };
  for (const value of Object.values(limits)) if (!Number.isSafeInteger(value) || value < 1) throw new RangeError("invalid versions limit");
  return { name: "versions", async execute(context) {
    let outputBytes = 0, inputBytes = 0;
    let hostFailure: { reason: unknown } | undefined;
    const check = () => {
      context.signal.throwIfAborted();
      try { context.checkBudget?.(); }
      catch (reason) { hostFailure = { reason }; throw reason; }
    };
    const backendContext = { ...context, checkBudget: check,
      ...(context.inputBudget ? { inputBudget: { maxBytes: context.inputBudget.maxBytes, check(totalBytes: number) {
        try { context.inputBudget!.check(totalBytes); }
        catch (reason) { hostFailure = { reason }; throw reason; }
      } } } : {}),
    };
    const display = (text: string) => escapeText(text, "display", bytes => {
      if (bytes > limits.maxOutputBytes - outputBytes) throw new Error("output byte limit exceeded");
    });
    const write = async (bytes: Uint8Array) => {
      check();
      outputBytes += bytes.byteLength;
      if (outputBytes > limits.maxOutputBytes) throw new Error("output byte limit exceeded");
      await context.stdout.write(bytes);
      check();
    };
    const output = async (text: string) => {
      // Reject oversized strings before allocating their UTF-8 representation.
      if (text.length > limits.maxOutputBytes - outputBytes) throw new Error("output byte limit exceeded");
      await write(new TextEncoder().encode(text));
    };
    try {
      check();
      const args = getCommandArguments(context).args;
      if (args.length === 1 && (args[0] === "--help" || args[0] === "-h")) { await output(help); return { exitCode: 0 }; }
      const parsed = parse(args, limits.maxEntries);
      const backend = options.backend;
      if (!backend) throw new Error("filesystem version history is unavailable; supply a versions backend");
      const path = normalizePath(parsed.path.startsWith("/") ? parsed.path : `${context.cwd}/${parsed.path}`);
      const maxInput = Math.min(limits.maxInputBytes, context.inputBudget?.maxBytes ?? Infinity);
      const read = async (revision: number | undefined) => {
        check();
        const remaining = maxInput - inputBytes;
        const bytes = await backend.read(path, revision, remaining, backendContext);
        check();
        if (!(bytes instanceof Uint8Array)) throw new Error("backend read must return Uint8Array bytes");
        if (bytes.byteLength > remaining) throw new Error("input byte limit exceeded");
        inputBytes += bytes.byteLength;
        backendContext.inputBudget?.check(inputBytes);
        return bytes;
      };
      if (parsed.command === "log") {
        let count = 0;
        check();
        for await (const entry of backend.log(path, { limit: parsed.limit, verbose: parsed.verbose, maxOutputBytes: limits.maxOutputBytes }, backendContext)) {
          check();
          validateRevision(entry.revision);
          await output(`------------------------------------------------------------------------\nr${entry.revision} | ${display(entry.author ?? "")} | ${display(entry.date)}\n`);
          if (parsed.verbose && entry.changes) {
            if (entry.changes.length > limits.maxEntries) throw new Error("changed paths exceed entry limit");
            await output("Changed paths:\n");
            for (const change of entry.changes) { check(); await output(`   ${display(change.action)} ${display(change.path)}\n`); }
          }
          if (entry.message) await output(`\n${display(entry.message)}\n`);
          if (++count >= parsed.limit) break;
        }
        if (count) await output("------------------------------------------------------------------------\n");
      } else if (parsed.command === "cat") {
        await write(await read(parsed.revision));
      } else if (parsed.command === "info" || parsed.command === "restore") {
        check();
        const info = await backend.info(path, backendContext);
        check();
        validateRevision(info.revision);
        if (parsed.command === "info") {
          await output(`Path: ${display(info.path)}\nNode Kind: ${display(info.kind)}\nRevision: ${info.revision}\nLast Changed Date: ${display(info.date)}\n`);
          if (info.size !== undefined) {
            if (!Number.isSafeInteger(info.size) || info.size < 0) throw new Error("invalid backend file size");
            await output(`Size: ${info.size}\n`);
          }
        } else {
          if (info.kind !== "file") throw new Error("restore requires a file");
          if (typeof info.currentVersion !== "string" || !info.currentVersion) throw new Error("restore requires a current version guard");
          check();
          await backend.restore(path, parsed.revision!, info.currentVersion, maxInput, backendContext);
          check();
        }
      } else {
        let leftRevision = parsed.revision, rightRevision = parsed.endRevision;
        if (parsed.change !== undefined) {
          rightRevision = parsed.change;
          check();
          for await (const previous of backend.log(path, { limit: 1, verbose: false, beforeRevision: parsed.change, maxOutputBytes: limits.maxOutputBytes }, backendContext)) {
            check();
            validateRevision(previous.revision);
            if (previous.revision >= parsed.change) throw new Error("invalid previous file revision");
            leftRevision = previous.revision;
            break;
          }
        }
        const left = leftRevision === undefined ? new Uint8Array() : await read(leftRevision);
        const right = await read(rightRevision);
        const fs = createMemoryFuseFileSystem();
        try {
          check();
          await writeFuseFile(fs, "/before", left, { signal: context.signal });
          await writeFuseFile(fs, "/after", right, { signal: context.signal });
          const label = display(path);
          const values = createCommandArguments(["-u", "--label", `${label} (revision ${leftRevision ?? 0})`,
            "--label", `${label} (${rightRevision === undefined ? "working copy" : `revision ${rightRevision}`})`, "/before", "/after"]);
          check();
          const result = await createDiffCommand({ maxInputBytes: maxInput, maxOutputBytes: limits.maxOutputBytes,
            maxLines: limits.maxLines, maxWork: limits.maxWork, maxMatrixCells: limits.maxMatrixCells,
          }).execute({ ...backendContext, command: "diff", args: values.args, argumentValues: values, fs, cwd: "/", env: {},
            stdin: toByteSource(""), stdout: { write },
            stderr: { async write(bytes) {
              if (hostFailure) throw hostFailure.reason;
              await context.stderr.write(bytes);
            } },
          });
          if (hostFailure) throw hostFailure.reason;
          check();
          // SVN diff succeeds whether or not the contents differ.
          if (result.exitCode > 1) return { exitCode: 1 };
        } finally { await fs.destroy(); }
      }
      check();
      return { exitCode: 0 };
    } catch (error) {
      if (hostFailure) throw hostFailure.reason;
      check();
      await writeText(context.stderr, `versions: ${escapeText((error instanceof Error ? error.message : "operation failed").slice(0, 1000), "display")}\n`);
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
