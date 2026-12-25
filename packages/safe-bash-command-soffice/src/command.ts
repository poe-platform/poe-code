import { readFuseFile, writeFuseFile, mkdirFusePath } from "@poe-code/safe-fs/runtime-core";
import { resolvePath } from "@poe-code/safe-fs/core";
import type { FuseFileSystem } from "@poe-code/safe-fs/contracts";
import { writeBytes, type ByteSink } from "safe-bash-contracts/io";
import { writeFileOutput } from "safe-bash-contracts/filesystem-output-budget";
import { commandRuntimeIdentity, getCommandArguments, type CommandContext, type CommandDefinition } from "safe-bash-contracts/command";
import { createOutputOperation } from "safe-bash-contracts/output";
import type { VirtualShellPlugin } from "safe-bash-contracts/plugin";
import { parseSofficeArguments } from "./arguments.js";

export interface SofficeLimits {
  readonly maxInputBytes: number;
  readonly maxOutputBytes: number;
  readonly maxArgumentBytes: number;
}

export function resolveLimits(options: SofficeCommandOptions): SofficeLimits {
  const limits = { maxInputBytes: Infinity, maxOutputBytes: Infinity, maxArgumentBytes: Infinity, ...options.limits };
  for (const [name, value] of Object.entries(limits)) {
    if (value !== Infinity && (!Number.isSafeInteger(value) || value < 0)) throw new RangeError(`${name} limit must be a nonnegative safe integer or Infinity`);
  }
  return limits;
}

export interface SofficeCommandOptions {
  readonly limits?: Partial<SofficeLimits>;
  readonly replace?: boolean;
}

export interface SofficeCliResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

export interface SofficeFileOptions {
  readonly filesystem: FuseFileSystem;
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly signal?: AbortSignal;
  readonly stdout: ByteSink;
  readonly stderr: ByteSink;
  readonly limits?: Partial<SofficeLimits>;
  readonly inputBudget?: { check(bytes: number): void };
  readonly registerCleanup?: NonNullable<CommandContext["registerCleanup"]>;
}

/** File SDK and shell entrypoint share the supplied filesystem and output lifetime. */
export async function runSofficeFileCli(argv: readonly string[], options: SofficeFileOptions): Promise<{ exitCode: number }> {
  const context = { ...options, fs: options.filesystem, cwd: options.cwd ?? "/", env: options.env ?? {}, signal: options.signal ?? new AbortController().signal };
  const limits = resolveLimits(options);
  let outputBytes = 0;
  const chargeOutput = (bytes: number) => {
    outputBytes += bytes;
    if (outputBytes > limits.maxOutputBytes) throw new RangeError("Output byte limit exceeded");
  };
  const invocation = createOutputOperation(context, { write: async () => {} });
  try {
    const argumentBytes = argv.reduce((total, arg) => total + new TextEncoder().encode(arg).byteLength + 1, 0);
    if (argumentBytes > limits.maxArgumentBytes) throw new RangeError("Argument byte limit exceeded");

    const vfsFiles = new Map<string, Uint8Array>();
    const parsed = parseSofficeArguments(argv, context.cwd);
    const structured = [".pdf", ".html", ".htm", ".xls"];
    if (!("exitCode" in parsed) && parsed.catMode && !parsed.convertSpec && parsed.inputs.length &&
        parsed.inputs.every(path => !structured.some(extension => path.toLowerCase().endsWith(extension)))) {
      const stdout = invocation.child(context.stdout);
      const { catRetainedText } = await import("./retained-text.js");
      const result = await catRetainedText(parsed.inputs, { ...context, signal: invocation.signal }, stdout.output, limits, chargeOutput);
      if (result.stderr) await writeBytes(context.stderr, new TextEncoder().encode(result.stderr), invocation.signal);
      return { exitCode: result.exitCode };
    }
    if (!("exitCode" in parsed)) {
      const stdout = invocation.child(context.stdout);
      const { tryRetainedTextConversion } = await import("./retained-conversion.js");
      const retained = await tryRetainedTextConversion(parsed, { ...context, signal: invocation.signal, stdout: stdout.output }, limits, chargeOutput);
      if (retained) return retained;
    }
    let inputBytes = 0;
    for (const token of "exitCode" in parsed ? [] : parsed.inputs) {
      const abs = resolvePath(context.cwd, token);
      if (vfsFiles.has(abs)) continue;
      let bytes: Uint8Array;
      try {
        bytes = await readFuseFile(context.fs, abs, { signal: invocation.signal });
      } catch {
        invocation.signal.throwIfAborted();
        // The runner reports unreadable source operands consistently for both APIs.
        continue;
      }
      inputBytes += bytes.byteLength;
      context.inputBudget?.check(inputBytes);
      if (inputBytes > limits.maxInputBytes) throw new RangeError("Input byte limit exceeded");
      vfsFiles.set(abs, bytes);
    }

    const existingSnap = new Map(vfsFiles);
    const res = "exitCode" in parsed ? parsed
      : await (await import("./index.js")).runSofficeCli(argv, vfsFiles, context.cwd, { signal: invocation.signal, env: context.env });

    if (res.stderr) {
      await writeBytes(context.stderr, new TextEncoder().encode(res.stderr), invocation.signal);
    }
    if (res.stdout) {
      chargeOutput(new TextEncoder().encode(res.stdout).byteLength);
      const stdout = invocation.child(context.stdout);
      await writeBytes(stdout.output, new TextEncoder().encode(res.stdout), invocation.signal);
    }

    for (const [fileKey, fileBytes] of vfsFiles.entries()) {
      if (existingSnap.get(fileKey) !== fileBytes) {
        chargeOutput(fileBytes.byteLength);
        const abs = resolvePath(context.cwd, fileKey);
        const parentDir = abs.slice(0, abs.lastIndexOf("/")) || "/";
        try {
          await mkdirFusePath(context.fs, parentDir, { recursive: true, signal: invocation.signal });
        } catch {
          // Directory may already exist
        }
        await writeFileOutput(context, fileBytes, data => writeFuseFile(context.fs, abs, data, { signal: invocation.signal }));
      }
    }

    return { exitCode: res.exitCode };
  } finally {
    await invocation.close();
    if (typeof (globalThis as { gc?: () => void }).gc === "function") {
      try { const gc = (globalThis as { gc?: () => void }).gc!; gc(); gc(); } catch { /* Optional collection must not mask command results. */ }
    }
  }
}

export async function soffice(context: CommandContext, options: SofficeCommandOptions = {}): Promise<{ exitCode: number }> {
  return runSofficeFileCli(getCommandArguments(context).args, {
    filesystem: context.fs, cwd: context.cwd, env: context.env, signal: context.signal,
    stdout: context.stdout, stderr: context.stderr,
    ...(options.limits ? { limits: options.limits } : {}),
    ...(context.inputBudget ? { inputBudget: context.inputBudget } : {}),
    ...(context.registerCleanup ? { registerCleanup: context.registerCleanup } : {})
  });
}

export function createSofficeCommand(options: SofficeCommandOptions = {}): CommandDefinition {
  return Object.freeze({
    name: "soffice",
    runtimeIdentity: commandRuntimeIdentity,
    description: "Headless document/spreadsheet/presentation to PDF and CSV converter via @poe-code/pdf-ast",
    execute(context: CommandContext) {
      return soffice(context, options);
    }
  });
}

export const sofficeCommand: CommandDefinition = createSofficeCommand();

export function createLibreofficeCommand(options: SofficeCommandOptions = {}): CommandDefinition {
  return Object.freeze({
    name: "libreoffice",
    runtimeIdentity: commandRuntimeIdentity,
    description: "Headless LibreOffice document/spreadsheet/presentation to PDF converter via @poe-code/pdf-ast",
    execute(context: CommandContext) {
      return soffice(context, options);
    }
  });
}

export const libreofficeCommand: CommandDefinition = createLibreofficeCommand();

export function sofficeCommands(options: SofficeCommandsOptions = {}): VirtualShellPlugin {
  const commands = createSofficeCommands(options);
  const replace = options.replace ?? false;
  return {
    name: "soffice",
    setup(host) {
      for (const command of commands) host.commands.register(command, { replace });
    }
  };
}

export type SofficeCommandsOptions = SofficeCommandOptions;

export function createSofficeCommands(options: SofficeCommandsOptions = {}): readonly CommandDefinition[] {
  return Object.freeze([createSofficeCommand(options), createLibreofficeCommand(options)]);
}
