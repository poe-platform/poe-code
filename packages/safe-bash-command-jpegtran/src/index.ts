import { readFuseFile, resolveFuseParent, statFusePath } from "@poe-code/safe-fs/runtime-core";
import { commandRuntimeIdentity, getCommandArguments, isFsError, normalizePath, toByteSource, writeBytes, type CommandDefinition, type VirtualShellPlugin } from "safe-bash-contracts";
import { rotateJpeg90, type JpegtranLimits } from "./jpeg.js";
export type { JpegtranLimits } from "./jpeg.js";
export interface JpegtranCommandsOptions {
  readonly limits?: Partial<JpegtranLimits>;
  readonly replace?: boolean;
}
const help = `Usage: jpegtran -copy all -rotate 90 (-trim | -perfect) -outfile OUTPUT INPUT
Rotate baseline JPEG coefficients 90 degrees clockwise without raster decoding.
-trim removes an incomplete bottom MCU edge; -perfect rejects that edge.
-copy all retains ICC, EXIF Orientation and the embedded thumbnail unchanged.
Only 8-bit baseline, single interleaved scans are supported.
-help, --help       Show help
-version, --version Show version
`;
export function createJpegtranCommand(options: JpegtranCommandsOptions = {}): CommandDefinition {
  const limits: JpegtranLimits = { maxInputBytes: 32 * 1024 * 1024, maxCoefficientBytes: 64 * 1024 * 1024, maxBlocks: 524288, maxOutputBytes: 64 * 1024 * 1024, ...options.limits };
  for (const [key, value] of Object.entries(limits)) if (!Number.isSafeInteger(value) || value < 1) throw new Error(`Invalid ${key}`);
  return {
    name: "jpegtran",
    runtimeIdentity: commandRuntimeIdentity,
    async execute(context) {
      try {
        context.signal.throwIfAborted(); context.checkBudget?.();
        const args = getCommandArguments(context).args;
        if (args.length === 1 && ["-help", "--help", "-version", "--version"].includes(args[0]!)) {
          await writeBytes(context.stdout, new TextEncoder().encode(args[0]!.endsWith("help") ? help : "jpegtran (Safe Bash coefficient transform) 1\n"), context.signal);
          return { exitCode: 0 };
        }
        let input: string | undefined, output: string | undefined, mode: string | undefined, copy = false, rotate = false;
        for (let i = 0; i < args.length; i++) {
          const arg = args[i]!;
          if (arg === "-copy" && !copy) { if (args[++i] !== "all") throw new Error("Only -copy all is supported"); copy = true; }
          else if (arg === "-rotate" && !rotate) { if (args[++i] !== "90") throw new Error("Only -rotate 90 is supported"); rotate = true; }
          else if ((arg === "-trim" || arg === "-perfect") && !mode) mode = arg;
          else if (arg === "-outfile" && output === undefined) output = args[++i];
          else if (!arg.startsWith("-") && input === undefined) input = arg;
          else throw new Error(`Unsupported argument: ${arg}`);
        }
        if (!input || !output || !mode || !copy || !rotate) throw new Error(help.trim());
        const inputPath = normalizePath(input.startsWith("/") ? input : `${context.cwd}/${input}`), outputPath = normalizePath(output.startsWith("/") ? output : `${context.cwd}/${output}`);
        const bytes = await readFuseFile(context.fs, inputPath, { signal: context.signal, maxBytes: Math.min(limits.maxInputBytes, context.inputBudget?.maxBytes ?? Infinity) });
        context.inputBudget?.check(bytes.length);
        const result = await rotateJpeg90(bytes, mode === "-perfect", limits, context.signal, context.checkBudget);
        // Publication is atomic and conditional; unsupported filesystems fail closed.
        if (!context.fs.publish) throw new Error("Filesystem does not support atomic publication");
        let previous;
        try { previous = await statFusePath(context.fs, outputPath, { signal: context.signal, followFinal: false }); }
        catch (error) { if (!isFsError(error, "ENOENT")) throw error; }
        if (previous && (previous.type !== "file" || !previous.revision)) throw new Error("Output must be a regular file with atomic publication support");
        const parent = await resolveFuseParent(context.fs, outputPath, { signal: context.signal });
        try {
          context.signal.throwIfAborted(); context.checkBudget?.();
          const entry = await context.fs.publish(parent.ino, parent.name, toByteSource(result), {
            expected: previous?.revision ?? null, ancestors: parent.ancestors, signal: context.signal,
            ...(previous?.mode === undefined ? {} : { mode: previous.mode & 0o7777 }),
          });
          await context.fs.forget(entry.ino, 1);
        } finally { await parent.forget(); }
        return { exitCode: 0 };
      } catch (error) {
        context.signal.throwIfAborted();
        await writeBytes(context.stderr, new TextEncoder().encode(`jpegtran: ${error instanceof Error ? error.message : String(error)}\n`), context.signal);
        return { exitCode: 1 };
      }
    },
  };
}
export function createJpegtranCommands(options: JpegtranCommandsOptions = {}): readonly CommandDefinition[] {
  return Object.freeze([createJpegtranCommand(options)]);
}
export function jpegtranCommands(options: JpegtranCommandsOptions = {}): VirtualShellPlugin {
  const commands = createJpegtranCommands(options);
  return { name: "jpegtran-commands", setup(host) { for (const command of commands) host.commands.register(command, { replace: options.replace ?? false }); } };
}
