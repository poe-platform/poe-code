import {
  buildGeometry, decodeScadSource, encodePng, evaluateScad, exportGeometry, exportHtml, parseScad, renderImage,
  type Geometry, type ScadValue
} from "openscad-engine";
import {
  collectBytes, commandRuntimeIdentity, getCommandArguments, InputByteBudget, pathOf,
  readFuseFileStream, writeBytes, writeFileOutput, writeFuseFile,
  type CommandDefinition, type VirtualShellPlugin
} from "safe-bash-contracts";
import { help, parseArguments, type Arguments } from "./arguments.js";
import { imageCamera } from "./camera.js";

export interface OpenScadLimits {
  readonly maxInputBytes: number;
  readonly maxOutputBytes: number;
  readonly maxNodes: number;
  readonly maxDepth: number;
  readonly maxFiles: number;
  readonly maxIncludeDepth: number;
  readonly maxSteps: number;
  readonly maxCallDepth: number;
  readonly maxValues: number;
  readonly maxSceneNodes: number;
  readonly maxVertices: number;
  readonly maxFaces: number;
  readonly maxOperations: number;
  readonly maxPixels: number;
}
export interface OpenScadCommandsOptions {
  readonly replace?: boolean;
  readonly limits?: Partial<OpenScadLimits>;
  readonly defines?: Readonly<Record<string, ScadValue>>;
  readonly libraryPaths?: readonly string[];
}

export function createOpenScadCommand(options: OpenScadCommandsOptions = {}): CommandDefinition {
  const limits: OpenScadLimits = {
    maxInputBytes: 16 * 1024 * 1024, maxOutputBytes: 128 * 1024 * 1024,
    maxNodes: 1_000_000, maxDepth: 256, maxFiles: 1024, maxIncludeDepth: 64,
    maxSteps: 10_000_000, maxCallDepth: 128, maxValues: 1_000_000, maxSceneNodes: 100_000,
    maxVertices: 2_000_000, maxFaces: 1_000_000, maxOperations: 20_000_000, maxPixels: 16_777_216,
    ...options.limits
  };
  for (const [name, value] of Object.entries(limits)) if (!Number.isSafeInteger(value) || value < 0) throw new RangeError(`${name} must be a nonnegative safe integer`);
  return {
    name: "openscad", description: "Build SCAD models, render PNG images and export offline HTML viewers", runtimeIdentity: commandRuntimeIdentity,
    async execute(context) {
      return new InputByteBudget(limits.maxInputBytes, context.inputBudget).run(context, async context => {
        context.signal.throwIfAborted(); context.checkBudget?.();
        const values = getCommandArguments(context).args;
        let args: Arguments;
        try { args = parseArguments(values); }
        catch (error) { await writeBytes(context.stderr, new TextEncoder().encode(`openscad: ${error instanceof Error ? error.message : String(error)}\n`), context.signal); return { exitCode: 1 }; }
        if (args.help || args.version) {
          await writeBytes(context.stdout, new TextEncoder().encode(args.help ? help : "openscad (independent Safe Bash engine)\n"), context.signal);
          return { exitCode: 0 };
        }
        if (args.outputs.some(output => output.filename === "-") && context.stdout.ownedOutput)
          context = { ...context, signal: AbortSignal.any([context.signal, context.stdout.ownedOutput.consumerClosed]) };
        const files = new Map<string, Uint8Array>();
        let inputBytes = 0, outputBytes = 0, hostFailure: { reason: unknown } | undefined;
        const check = (): void => {
          context.signal.throwIfAborted();
          try { context.checkBudget?.(); } catch (reason) { hostFailure = { reason }; throw reason; }
        };
        const readFile = async (name: string): Promise<Uint8Array> => {
          check();
          const filename = pathOf(context, name), cached = files.get(filename);
          if (cached) return cached;
          if (files.size >= limits.maxFiles) throw new RangeError("input file limit exceeded");
          const bytes = await collectBytes(readFuseFileStream(context.fs, filename, { signal: context.signal, maxBytes: limits.maxInputBytes - inputBytes }), { signal: context.signal, maxBytes: limits.maxInputBytes - inputBytes });
          inputBytes += bytes.length; files.set(filename, bytes); check(); return bytes;
        };
        const write = async (bytes: Uint8Array, filename: string, sink = context.stdout): Promise<void> => {
          check();
          if (bytes.length > limits.maxOutputBytes - outputBytes) throw new RangeError("output byte limit exceeded");
          outputBytes += bytes.length;
          try {
            if (filename === "-") await writeBytes(sink, bytes, context.signal);
            else await writeFileOutput(context, bytes, data => writeFuseFile(context.fs, pathOf(context, filename), data, { signal: context.signal }));
          } catch (reason) { hostFailure = { reason }; throw reason; }
        };
        const diagnostics = async (text: string): Promise<void> => write(new TextEncoder().encode(text), "-", context.stderr);
        let geometry: Geometry | undefined, echoes = "";
        try {
          if (args.outputs.length > limits.maxFiles) throw new RangeError("output file limit exceeded");
          const defines: Record<string, ScadValue> = { ...options.defines, ...(args.preview !== undefined ? { $preview: args.preview } : {}) };
          for (const definition of args.defines) for (const statement of parseScad(definition + ";", { ...limits, maxSourceBytes: limits.maxInputBytes, signal: context.signal })) {
            if (statement.kind === "assignment") delete defines[statement.name];
            else if (statement.kind !== "empty") throw new Error("-D requires a variable assignment");
          }
          const bytes = args.input === "-" ? await collectBytes(context.stdin, { signal: context.signal, maxBytes: limits.maxInputBytes }) : await readFile(args.input);
          if (args.input === "-") inputBytes += bytes.length;
          const filename = args.input === "-" ? pathOf(context, "stdin.scad") : pathOf(context, args.input);
          const libraryPaths = [...options.libraryPaths ?? [], ...context.env.OPENSCADPATH?.split(":").filter(Boolean) ?? []].map(path => pathOf(context, path));
          const source = decodeScadSource(bytes) + args.defines.map(definition => `\n${definition};`).join("");
          const evaluation = await evaluateScad(source, { ...limits, maxSourceBytes: limits.maxInputBytes, filename, readFile, libraryPaths,
            defines, signal: context.signal });
          check();
          echoes = evaluation.echoes.map(echo => `ECHO: ${echo.text}\n`).join("");
          if (!args.quiet) {
            if (echoes && !args.outputs.some(output => output.format === "echo")) await diagnostics(echoes);
            for (const diagnostic of evaluation.diagnostics) await diagnostics(`${diagnostic.severity.toUpperCase()}: ${diagnostic.message} in file ${diagnostic.location.file}, line ${diagnostic.location.line}\n`);
          }
          if (args.hardwarnings && evaluation.diagnostics.length) throw new Error("stopped because --hardwarnings is enabled");
          if (args.outputs.some(output => output.format !== "echo")) {
            geometry = await buildGeometry(evaluation.scene, { ...limits, maxAssetBytes: limits.maxInputBytes, maxAssetFiles: limits.maxFiles, fonts: evaluation.fonts, readFile, libraryPaths, signal: context.signal });
            if (!geometry || (geometry.dimension === 3 ? !geometry.faces.length : !geometry.contours.length)) throw new Error("top level object is empty");
          }
        } catch (error) {
          context.signal.throwIfAborted(); if (hostFailure) throw hostFailure.reason;
          await writeBytes(context.stderr, new TextEncoder().encode(`openscad: ${error instanceof Error ? error.message : String(error)}\n`), context.signal);
          return { exitCode: 1 };
        }
        for (const output of args.outputs) {
          let bytes: Uint8Array;
          try {
            check();
            const controls = { ...limits, maxOutputBytes: limits.maxOutputBytes - outputBytes, signal: context.signal };
            if (output.format === "echo") bytes = new TextEncoder().encode(echoes);
            else if (output.format === "png") bytes = encodePng(await renderImage(geometry!, { ...controls, width: args.width, height: args.height, camera: imageCamera(geometry!, args) }), controls.maxOutputBytes);
            else if (output.format === "html") bytes = new TextEncoder().encode(await exportHtml(geometry!, { ...controls, ...(args.title !== undefined ? { title: args.title } : {}) }));
            else bytes = await exportGeometry(geometry!, { ...controls, format: output.format, ...(args.title !== undefined ? { title: args.title } : {}) });
          } catch (error) {
            context.signal.throwIfAborted(); if (hostFailure) throw hostFailure.reason;
            await writeBytes(context.stderr, new TextEncoder().encode(`openscad: ${error instanceof Error ? error.message : String(error)}\n`), context.signal);
            return { exitCode: 1 };
          }
          await write(bytes, output.filename);
        }
        if (args.dependencies) {
          const escape = (path: string): string => path.replaceAll("\\", "\\\\").replaceAll("$", "$$").replaceAll("#", "\\#").replaceAll(" ", "\\ ").replaceAll(":", "\\:");
          const targets = args.outputs.map(output => escape(output.filename)).join(" ");
          await write(new TextEncoder().encode(`${targets}: ${[...files.keys()].map(escape).join(" ")}\n`), args.dependencies);
        }
        return { exitCode: 0 };
      });
    }
  };
}

export function createOpenScadCommands(options: OpenScadCommandsOptions = {}): readonly CommandDefinition[] { return [createOpenScadCommand(options)]; }
export function openScadCommands(options: OpenScadCommandsOptions = {}): VirtualShellPlugin {
  const commands = createOpenScadCommands(options);
  return { name: "openscad-commands", setup(host) { for (const command of commands) host.commands.register(command, { replace: options.replace ?? false }); } };
}
