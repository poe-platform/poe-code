import {resolvePath, readFuseFile, readFuseFileStream, writeFuseFile, statFusePath, mkdirFusePath, type FuseFileSystem} from "@poe-code/safe-fs/core";
import { inspectFormats, inspectCommand } from "./inspection.js";
import { PandocError, UnknownReaderError } from "./errors.js";
import { convert, convertToOutput } from "./engine.js";
import type { ConversionContext, ResourceFileSystem, StreamingOutputCapability } from "./types.js";
import { resolveConversionArgs } from "./defaults.js";
import type { CommandInputs } from "./cli.js";
export { createPandocCommand, createPandocCommands, pandocCommands } from "./command.js";
export type { PandocCommandsOptions } from "./command.js";

const errorStatuses: Readonly<Record<string, number>> = {
  E_FORMAT_REQUIRED: 2, E_FORMAT: 2, E_EXTENSION: 2, E_OPTION: 2, E_METADATA: 2,
  E_CAPABILITY: 3, E_PARSE: 4, E_AST: 4, E_ENCODING: 4,
  E_UNSUPPORTED_FEATURE: 5, E_RESOURCE_DENIED: 6, E_RESOURCE_MISSING: 6,
  E_LIMIT: 7, E_LAYOUT: 8, E_IO: 9, E_CANCELLED: 130, E_INTERNAL: 1,
  E_RESOURCE: 6, E_WARNINGS: 2
};

/** Structural subset of safe-bash CommandContext: no filesystem or ambient host access. */
export interface FormatInspectionContext {
  readonly args: readonly string[];
  readonly signal: AbortSignal;
  readonly stdout: { write(bytes: Uint8Array): Promise<void> };
  readonly stderr: { write(bytes: Uint8Array): Promise<void> };
}

export interface PandocCommandContext extends FormatInspectionContext, CommandInputs {
  readonly fs?: FuseFileSystem;
  readonly stdin: AsyncIterable<Uint8Array> | Iterable<Uint8Array>;
}

/** Opt-in conversion adapter. File access requires explicit injected callbacks;
 * all conversion and limits belong to the SDK. It never invokes native tools. */
export function createStandalonePandocCommand(capabilities: Omit<ConversionContext, "output" | "signal" | "resources" | "resourceFiles" | "resourceCwd"> & {readonly workingFiles?: import("./types.js").WorkingStorageOptions} = {}) {
  const configured: typeof capabilities = Object.fromEntries(Object.keys(capabilities)
    .filter(key => ["reader", "writer", "filters", "limits", "yield", "workingFiles"].includes(key))
    .map(key => [key, capabilities[key as keyof typeof capabilities]]));
  return {
    name: "pandoc",
    description: "Convert explicit inputs and formats or list format capabilities",
    async execute(context: PandocCommandContext): Promise<{exitCode: number}> {
      context.signal.throwIfAborted();
      const encoder = new TextEncoder();
      let bytes: Uint8Array;
      let outputFailure: {reason: unknown} | undefined;
      try {
        const information = inspectCommand(context.args, configured);
        if (information !== undefined) bytes = encoder.encode(information);
        else {
          const files: CommandInputs = context.fs ? {
            ...(context.cwd === undefined ? {} : {cwd: context.cwd}), stdin: context.stdin,
            ...(context.createOutput ? {createOutput: context.createOutput.bind(context)} : {}),
            readStream: (path, signal) => readFuseFileStream(context.fs!, resolvePath(context.cwd ?? "/", path), {signal}),
            readFile: (path, signal, maxBytes) => readFuseFile(context.fs!, resolvePath(context.cwd ?? "/", path), {signal, ...(maxBytes === undefined || maxBytes === Infinity ? {} : {maxBytes})}),
            writeFile: (path, bytes, signal) => writeFuseFile(context.fs!, resolvePath(context.cwd ?? "/", path), bytes, {signal})
          } : context;
          const {options, operands, destination, limits, warnings} = await resolveConversionArgs(context.args, files, context.signal, configured);
          for (const warning of warnings) {
            await context.stderr.write(encoder.encode(`[WARNING] ${warning}\n`));
            context.signal.throwIfAborted();
          }
          const inputs = (operands ?? [{chunks: context.stdin}]).map(input => ({...input, ...(input.base === undefined && context.cwd !== undefined ? {base: context.cwd} : {})}));
          const resourceFiles: ResourceFileSystem | undefined = context.fs === undefined ? undefined : {
            lstat: path => statFusePath(context.fs!, path, {signal: context.signal, followFinal: false}),
            readFile: (path, options) => readFuseFile(context.fs!, path, {signal: context.signal, ...options}),
            readStream: (path, options) => readFuseFileStream(context.fs!, path, {signal: context.signal, ...options}),
            mkdir: async (path, options) => { await mkdirFusePath(context.fs!, path, {signal: context.signal, ...options}); },
            writeFile: (path, bytes, options) => writeFuseFile(context.fs!, path, bytes, {signal: context.signal, ...options})
          };
          const conversion = {...configured, limits, signal: context.signal,
            ...(resourceFiles === undefined ? {} : {resourceFiles, resources: {resolve: (id: string, base: string | undefined, signal: AbortSignal | undefined) => readFuseFile(context.fs!, `${base ?? context.cwd ?? "/"}/${id}`, {...(signal === undefined ? {} : {signal})})}}),
            ...(context.cwd === undefined ? {} : {resourceCwd: context.cwd})};
          let destinationOutput: StreamingOutputCapability | undefined;
          const output: StreamingOutputCapability = destination !== undefined && files.createOutput ? {
            async write(bytes, signal) {
              destinationOutput ??= files.createOutput!(destination, signal ?? context.signal);
              (signal ?? context.signal).throwIfAborted();
              await destinationOutput.write(bytes, signal);
            },
            async close(signal) {
              destinationOutput ??= files.createOutput!(destination, signal ?? context.signal);
              (signal ?? context.signal).throwIfAborted();
              await destinationOutput.close(signal);
            },
            async abort(reason) {await destinationOutput?.abort(reason);}
          } : {async write(bytes) {
            try {await context.stdout.write(bytes);} catch (reason) {outputFailure = {reason}; throw reason;}
          }, async close() {}, async abort() {}};
          const result = destination === undefined || files.createOutput
            ? await convertToOutput(inputs, options, {...conversion, output})
            : await convert(inputs, options, {...conversion, output: {publish: async (bytes: Uint8Array, signal: AbortSignal | undefined) => files.writeFile!(destination, bytes, signal!)}});
          for(const diagnostic of result.diagnostics) {
            await context.stderr.write(encoder.encode(`${diagnostic.code}: ${diagnostic.location ? `${diagnostic.location}: ` : ""}${diagnostic.message}\n`));
            context.signal.throwIfAborted();
          }
          if (result.kind === "output") return {exitCode: 0};
          bytes = result.kind === "text" ? encoder.encode(result.text) : result.bytes;
          if (destination !== undefined) return {exitCode: 0};
        }
      } catch(error) {
        context.signal.throwIfAborted();
        if (outputFailure) throw outputFailure.reason;
        if(!(error instanceof PandocError)) throw error;
        if (error instanceof UnknownReaderError) {
          await context.stderr.write(encoder.encode(`${error.message}\n`));
          context.signal.throwIfAborted();
          return {exitCode: 21};
        }
        // AST messages already include their path; capability messages do not.
        const location = error.location && !error.message.startsWith(`${error.location}:`) ? `${error.location}: ` : "";
        await context.stderr.write(encoder.encode(`${error.code}: ${location}${error.message}\n`));
        context.signal.throwIfAborted();
        return {exitCode: error.code === "E_AST" && error.format === "json" && error.operation !== "write" ? 64 : errorStatuses[error.code] ?? 1};
      }
      await context.stdout.write(bytes);
      context.signal.throwIfAborted();
      return {exitCode: 0};
    }
  };
}
/** Opt-in safe-bash command for registry inspection; conversion command wiring is separate. */
export function createFormatInspectionCommand(capabilities: ConversionContext = {}) {
  return {
    name: "pandoc",
    description: "List available document formats and dialect extensions",
    async execute(context: FormatInspectionContext): Promise<{ exitCode: number }> {
      context.signal.throwIfAborted();
      let text: string;
      try {
        text = inspectFormats(context.args, capabilities);
      } catch (error) {
        if (!(error instanceof PandocError)) throw error;
        await context.stderr.write(new TextEncoder().encode(`${error.code}: ${error.message}\n`));
        context.signal.throwIfAborted();
        return { exitCode: 2 };
      }
      await context.stdout.write(new TextEncoder().encode(text));
      context.signal.throwIfAborted();
      return { exitCode: 0 };
    }
  };
}
