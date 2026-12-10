import { publishPptxSource, assertPptxStreamPublication } from "./streaming-publication.js";
import { sameRetainedIdentity, createPptxInputSession, type PptxStreamingIO, type PptxRetainedInput } from "./streaming-inputs.js";
export type { PptxStreamingIO, PptxRetainedInput } from "./streaming-inputs.js";
import { verifyOriginalInput } from "./original-input.js";
import { shellValueByteLength } from "safe-bash-contracts/value";
import { collectBytes, FsError, getCommandArguments, writeBytes, type ByteSource, type CommandDefinition, type VirtualShellPlugin } from "safe-bash-contracts";
import { scopeFuseFileSystem, resolveFuseParent, resolveFusePath, mkdirFusePath, type FuseEntry } from "@poe-code/safe-fs/runtime-core";
import { pathOf } from "safe-bash-io-engine/internal";
import { inputRequirements } from "safe-bash-io-engine/portable-requirements";

export interface PptxCommandEngine {
  execute(request: {
    readonly args: readonly Uint8Array[];
    readonly signal: AbortSignal;
    readonly streaming: PptxStreamingIO;
    readonly readInput: (path: string, maxBytes: number) => Promise<Uint8Array>;
    readonly publishOutput?: (publication: {
      readonly inputPath?: string;
      readonly protectedInputPaths?: readonly string[] | AsyncIterable<string>;
      readonly outputPath: string;
      readonly bytes: Uint8Array | ByteSource;
      readonly originalBytes: Uint8Array | PptxRetainedInput;
      readonly inPlace: boolean;
      readonly force: boolean;
      readonly dryRun: boolean;
    }) => Promise<void>;
  }): Promise<{
    readonly exitCode: number;
    readonly stdout?: Uint8Array;
    readonly stderr?: Uint8Array;
  }>;
}

export interface PptxLimits {
  readonly maxArgumentBytes: number;
}

export interface PptxCommandsOptions {
  readonly engine?: PptxCommandEngine;
  readonly replace?: boolean;
  readonly limits?: Partial<PptxLimits>;
}

export function createPptxCommand(options: PptxCommandsOptions = {}): CommandDefinition {
  if (options.engine !== undefined && typeof options.engine.execute !== "function") throw new TypeError("An explicit pptx command engine is required.");
  if (options.replace !== undefined && typeof options.replace !== "boolean") throw new TypeError("pptx replace must be boolean");
  const maxArgumentBytes = options.limits?.maxArgumentBytes ?? Infinity;
  if (maxArgumentBytes !== Infinity && (!Number.isSafeInteger(maxArgumentBytes) || maxArgumentBytes < 0)) {
    throw new RangeError("maxArgumentBytes must be a nonnegative safe integer or Infinity");
  }
  let engine = options.engine;
  return { name: "pptx", filesystemRequirements: inputRequirements, async execute(context) {
    const arguments_ = getCommandArguments(context);
      let argumentBytes = 0;
      for (let index = 0; index < arguments_.args.length; index++) {
        const bytes = shellValueByteLength(arguments_.values[index]!);
        if (bytes > maxArgumentBytes - argumentBytes) throw new FsError("EFBIG", { message: "document argument limit exceeded" });
        argumentBytes += bytes;
      }
    const fs = scopeFuseFileSystem(context.fs, () => {}, context.signal);
    context = { ...context, fs };
    context.registerCleanup?.(() => fs.destroy());
    engine ??= (await import("./engine.js")).createPptxCommandEngine();
    const inputs = createPptxInputSession(context);
    let result: Awaited<ReturnType<PptxCommandEngine["execute"]>> | undefined;
    let failure: { error: unknown } | undefined;
    try {
      result = await engine.execute({
        streaming: inputs.io,
        args: arguments_.args.map((_, index) => arguments_.bytes(index)!),
        signal: context.signal,
        async readInput(path, maxBytes) {
          const source = await inputs.io.openInput(path, maxBytes);
          return collectBytes(source.stream(), { maxBytes, signal: context.signal });
        },
        async publishOutput(publication) {
          try {
            const { fs, signal } = context;
            signal.throwIfAborted();
            const input = publication.inputPath === undefined || publication.inputPath === "-" ? undefined : pathOf(context, publication.inputPath);
            const output = pathOf(context, publication.outputPath);
            if (publication.inPlace ? !input || input !== output : input === output) throw new FsError("EINVAL");
            await assertPptxStreamPublication(context, output);
            const parentPath = output.slice(0, output.lastIndexOf("/")) || "/";
            let parent;
            try { parent = await resolveFuseParent(fs, output, { signal }); }
            catch (error) {
              if (!(error instanceof FsError) || error.code !== "ENOENT" || !arguments_.args.includes("--output-dir")) throw error;
              {
                let ancestorPath = parentPath;
                for (;;) {
                  ancestorPath = ancestorPath.slice(0, ancestorPath.lastIndexOf("/")) || "/";
                  try {
                    const ancestor = await resolveFusePath(fs, ancestorPath, { signal });
                    if (ancestor.attr.type !== "directory") throw new FsError("ENOTDIR");
                    if (ancestor.attr.atomicPublication !== true) throw new FsError("ENOTSUP");
                    if (publication.dryRun) return;
                    break;
                  } catch (ancestorError) {
                    if (!(ancestorError instanceof FsError) || ancestorError.code !== "ENOENT" || ancestorPath === "/") throw ancestorError;
                  }
                }
              }
              await mkdirFusePath(fs, parentPath, { recursive: true, signal });
              parent = await resolveFuseParent(fs, output, { signal });
            }
            if (parent.attr.atomicPublication !== true) throw new FsError("ENOTSUP");
            let destination: FuseEntry | null;
            try { destination = await fs.lookup(parent.ino, parent.name, { signal }); }
            catch (error) {
              signal.throwIfAborted();
              if (!(error instanceof FsError) || error.code !== "ENOENT") throw error;
              destination = null;
            }
            if (destination && destination.attr.type !== "file") throw new FsError("EINVAL");
            if (destination) {
              let protectInput = false;
              for await (const path of publication.protectedInputPaths ?? []) {
                signal.throwIfAborted();
                if (path !== "-" && pathOf(context, path) === input) protectInput = true;
              }
              for (const observed of inputs.observations()) {
                if (observed.path === input && !protectInput) continue;
                if (observed.path === output || sameRetainedIdentity(observed.identity, destination)) throw new FsError("EINVAL");
              }
              if (!publication.inPlace) {
                if (!publication.force) throw new FsError("EEXIST");
                if (input && sameRetainedIdentity(await resolveFusePath(fs, input, { signal }), destination)) throw new FsError("EINVAL");
              }
            }
            if (publication.inPlace) {
              const original = inputs.snapshot(input!);
              if (!original || original.attr.type !== "file" || !destination || original.attr.revision === undefined
                || !sameRetainedIdentity(original, destination)) throw new FsError("EAGAIN");
              await fs.getattr(destination.ino, undefined, { signal, expected: original.attr.revision });
              await verifyOriginalInput(fs, input!, publication.originalBytes, signal);
              destination = original;
            }
            signal.throwIfAborted();
            if (!publication.dryRun) await publishPptxSource(context, output,
              publication.bytes instanceof Uint8Array ? [publication.bytes] : publication.bytes, destination, parent, async () => {
                if (publication.inPlace) await verifyOriginalInput(fs, input!, publication.originalBytes, signal);
              });
          } catch (error) {
            context.signal.throwIfAborted();
            const code = error instanceof FsError && error.code === "EAGAIN" ? "stale-input"
              : error instanceof FsError && error.code === "ENOTSUP" ? "publication-unsupported" : "io-failure";
            throw Object.assign(new Error("Output could not be published."), { code });
          }
        }
      });
      if (result.stdout?.length) await writeBytes(context.stdout, result.stdout, context.signal);
      if (result.stderr?.length) await writeBytes(context.stderr, result.stderr, context.signal);
    } catch (error) { failure = { error }; }
    try { await inputs.close(); } catch (error) { failure ??= { error }; }
    try { await fs.destroy(); } catch (error) { failure ??= { error }; }
    if (failure) { context.signal.throwIfAborted(); throw failure.error; }
    return { exitCode: result!.exitCode };
  } };
}

export function createPptxCommands(options: PptxCommandsOptions = {}): readonly CommandDefinition[] {
  return [createPptxCommand(options)];
}

export function pptxCommands(options: PptxCommandsOptions = {}): VirtualShellPlugin {
  const commands = createPptxCommands(options);
  const replace = options.replace ?? false;
  return { name: "pptx-commands", setup(host) {
    if (!replace && host.commands.has("pptx")) throw new Error("Command already registered: pptx");
    for (const command of commands) host.commands.register(command, { replace });
  } };
}
