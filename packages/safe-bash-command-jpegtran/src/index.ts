import { readFuseFile, resolveFuseParent, statFusePath } from "@poe-code/safe-fs/runtime-core";
import { commandRuntimeIdentity, getCommandArguments, isFsError, normalizePath, toByteSource, writeBytes, type CommandDefinition, type VirtualShellPlugin } from "safe-bash-contracts";
import { transformJpeg, type JpegtranLimits } from "./jpeg.js";
export type { JpegtranLimits } from "./jpeg.js";
export interface JpegtranCommandsOptions {
  readonly limits?: Partial<JpegtranLimits>;
  readonly replace?: boolean;
}
const help = `Usage: jpegtran -copy (all | none) (-rotate (90 | 180) | -flip horizontal) (-trim | -perfect) -outfile OUTPUT INPUT
Rotate JPEG coefficients 90 or 180 degrees clockwise, or flip horizontally, without raster decoding.
-trim removes incomplete MCU edges: bottom for 90, right for horizontal, both for 180.
-perfect rejects those edges instead of trimming them.
-copy all retains ICC, EXIF Orientation and the embedded thumbnail unchanged.
-copy none removes optional APP/COM metadata, retaining JFIF and Adobe color interpretation.
8-bit Huffman baseline and progressive inputs are supported; output is baseline.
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
        let input: string | undefined, output: string | undefined, mode: string | undefined;
        let copy: "all" | "none" | undefined;
        let transform: "90" | "180" | "horizontal" | undefined;
        for (let i = 0; i < args.length; i++) {
          const arg = args[i]!;
          if (arg === "-copy" && !copy) {
            const policy = args[++i];
            if (policy !== "all" && policy !== "none") throw new Error("Only -copy all or none is supported");
            copy = policy;
          }
          else if (arg === "-rotate" && !transform) {
            const angle = args[++i];
            if (angle !== "90" && angle !== "180") throw new Error("Only -rotate 90 or 180 is supported");
            transform = angle;
          }
          else if (arg === "-flip" && !transform) {
            if (args[++i] !== "horizontal") throw new Error("Only -flip horizontal is supported");
            transform = "horizontal";
          }
          else if ((arg === "-trim" || arg === "-perfect") && !mode) mode = arg;
          else if (arg === "-outfile" && output === undefined) output = args[++i];
          else if (!arg.startsWith("-") && input === undefined) input = arg;
          else throw new Error(`Unsupported argument: ${arg}`);
        }
        if (!input || !output || !mode || !copy || !transform) throw new Error(help.trim());
        const inputPath = normalizePath(input.startsWith("/") ? input : `${context.cwd}/${input}`), outputPath = normalizePath(output.startsWith("/") ? output : `${context.cwd}/${output}`);
        const bytes = await readFuseFile(context.fs, inputPath, { signal: context.signal, maxBytes: Math.min(limits.maxInputBytes, context.inputBudget?.maxBytes ?? Infinity) });
        context.inputBudget?.check(bytes.length);
        const result = await transformJpeg(bytes, transform, mode === "-perfect", copy, limits, context.signal, context.checkBudget);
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
