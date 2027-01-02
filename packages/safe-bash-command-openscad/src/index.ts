import {
  buildGeometry, decodeScadSource, encodePng, evaluateScad, exportCsg, exportGeometry, exportHtml, extractParameters, renderImage, ScadEvaluationError,
  type Diagnostic, type Geometry, type PreviewGeometry, type ScadValue, type PdfOptions, type SvgOptions, type Camera
} from "openscad-engine";
import {
  collectBytes, commandRuntimeIdentity, getCommandArguments, InputByteBudget, pathOf,
  readFuseFileStream, writeBytes, writeFileOutput, writeFuseFile,
  type CommandDefinition, type VirtualShellPlugin
} from "safe-bash-contracts";
import { help, exportHelp, parseArguments, parseAnimationSharding, type Arguments } from "./arguments.js";
import { imageColors } from "./colors.js";
import { imageCamera } from "./camera.js";
import { customizerDefinitions } from "./customizer.js";
import { exportSyntax } from "./ast.js";
import { createSummary, summaryText } from "./summary.js";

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
  readonly parameterFile?: string;
  readonly parameterSet?: string;
  readonly pdf?: PdfOptions;
  readonly svg?: SvgOptions;
  readonly camera?: Camera;
  readonly colorScheme?: string;
  readonly checkParameters?: boolean;
  readonly checkParameterRanges?: boolean;
  readonly csgLimit?: number;
  readonly preview?: boolean | "throwntogether";
  readonly viewAll?: boolean;
  readonly autoCenter?: boolean;
  readonly edges?: boolean;
  readonly axes?: boolean;
  readonly scales?: boolean;
  readonly animationFrames?: number;
  readonly animationSharding?: string;
  readonly summary?: readonly string[];
  readonly summaryFile?: string;
}

export function createOpenScadCommand(options: OpenScadCommandsOptions = {}): CommandDefinition {
  imageColors(options.colorScheme, 3, false);
  if (options.csgLimit !== undefined && (!Number.isSafeInteger(options.csgLimit) || options.csgLimit < 0)) throw new RangeError("csgLimit must be a nonnegative safe integer");
  if (options.checkParameterRanges !== undefined && typeof options.checkParameterRanges !== "boolean") throw new TypeError("checkParameterRanges must be a boolean");
  if (options.checkParameters !== undefined && typeof options.checkParameters !== "boolean") throw new TypeError("checkParameters must be a boolean");
  if (options.preview !== undefined && options.preview !== "throwntogether" && typeof options.preview !== "boolean") throw new TypeError('preview must be a boolean or "throwntogether"');
  if (options.edges !== undefined && typeof options.edges !== "boolean") throw new TypeError("edges must be a boolean");
  if (options.animationFrames !== undefined && (!Number.isSafeInteger(options.animationFrames) || options.animationFrames < 0)) throw new RangeError("animationFrames must be a nonnegative safe integer");
  if (options.axes !== undefined && typeof options.axes !== "boolean") throw new TypeError("axes must be a boolean");
  if (options.scales !== undefined && typeof options.scales !== "boolean") throw new TypeError("scales must be a boolean");
  if (options.summary !== undefined && (!Array.isArray(options.summary) || options.summary.some(value => typeof value !== "string"))) throw new TypeError("summary must be an array of categories");
  if (options.summaryFile !== undefined && (typeof options.summaryFile !== "string" || !options.summaryFile)) throw new TypeError("summaryFile must be a nonempty filename");
  const animationSharding = options.animationSharding === undefined ? undefined : parseAnimationSharding(options.animationSharding);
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
        try { args = parseArguments(values); imageColors(args.colorScheme, 3, false); }
        catch (error) { await writeBytes(context.stderr, new TextEncoder().encode(`openscad: ${error instanceof Error ? error.message : String(error)}\n`), context.signal); return { exitCode: 1 }; }
        if (args.help || args.version || args.helpExport) {
          await writeBytes(context.stdout, new TextEncoder().encode(args.help ? help : args.helpExport ? exportHelp : "openscad (independent Safe Bash engine)\n"), context.signal);
          return { exitCode: 0 };
        }
        const summaryFields = args.summary ?? options.summary ?? [], summaryFile = args.summaryFile ?? options.summaryFile;
        if ((args.outputs.some(output => output.filename === "-") || summaryFile === "-") && context.stdout.ownedOutput)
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
        const write = async (bytes: Uint8Array, filename: string, sink = context.stdout, append = false): Promise<void> => {
          check();
          if (bytes.length > limits.maxOutputBytes - outputBytes) throw new RangeError("output byte limit exceeded");
          outputBytes += bytes.length;
          try {
            if (filename === "-") await writeBytes(sink, bytes, context.signal);
            else await writeFileOutput(context, bytes, data => writeFuseFile(context.fs, pathOf(context, filename), data, { signal: context.signal, flag: append ? "a" : "w" }));
          } catch (reason) { hostFailure = { reason }; throw reason; }
        };
        const diagnostics = async (text: string): Promise<void> => write(new TextEncoder().encode(text), "-", context.stderr);
        const animationFrames = args.animationFrames ?? options.animationFrames ?? 0, frameCount = Math.max(1, animationFrames);
        const [shard, shardCount] = args.animationSharding ?? animationSharding ?? [1, 1];
        const firstFrame = animationFrames ? Number(BigInt(frameCount) * BigInt(shard - 1) / BigInt(shardCount)) : 0;
        const endFrame = animationFrames ? Number(BigInt(frameCount) * BigInt(shard) / BigInt(shardCount)) : 1;
        if (firstFrame === endFrame) return { exitCode: 0 };
        const targetFiles = new Set<string>();
        let source: string | undefined;
        for (let frame = firstFrame; frame < endFrame; frame++) {
          if (frame > firstFrame) await new Promise<void>(resolve => setTimeout(resolve, 0));
          const started = performance.now();
          const outputs = args.outputs.map(output => {
            let filename = output.filename;
            if (animationFrames && output.format !== "echo") {
              const dot = filename.lastIndexOf("."), extension = dot > filename.lastIndexOf("/") + 1 ? dot : filename.length;
              filename = filename.slice(0, extension) + String(frame).padStart(5, "0") + filename.slice(extension);
            }
            return { ...output, filename, preview: ["echo", "csg", "param", "png", "html"].includes(output.format)
              ? (args.preview ?? options.preview ?? true) !== false : false };
          });
          const thrownTogether = (args.preview ?? options.preview) === "throwntogether";
          const modes = new Map<boolean, { previewGeometry: PreviewGeometry | undefined; geometry: Geometry | undefined; echoes: string; csg: string; parameters: string }>();
          let ast = "";
          const hardWarning = new Error("stopped because --hardwarnings is enabled");
          try {
            const summaryFiles = summaryFile && summaryFile !== "-" && outputs.some(output => !["echo", "csg", "param", "ast"].includes(output.format)) ? 1 : 0;
            if (args.outputs.length > Math.floor((limits.maxFiles - summaryFiles) / (endFrame - firstFrame))) throw new RangeError("output file limit exceeded");
            if (animationFrames && args.outputs.some(output => output.filename === "-")) throw new Error("--animate is not supported when exporting to stdout");
            if (source === undefined) {
              const bytes = args.input === "-" ? await collectBytes(context.stdin, { signal: context.signal, maxBytes: limits.maxInputBytes }) : await readFile(args.input);
              if (args.input === "-") inputBytes += bytes.length;
              source = decodeScadSource(bytes);
            }
            const filename = args.input === "-" ? pathOf(context, "stdin.scad") : pathOf(context, args.input);
            const libraryPaths = [...options.libraryPaths ?? [], ...context.env.OPENSCADPATH?.split(":").filter(Boolean) ?? []].map(path => pathOf(context, path));
            let definitions = args.defines.map(definition => `${definition};`).join("\n");
            const schemaDefinitions = definitions;
            let parameterValues: Record<string, ScadValue> = {};
            const parameterWarnings = new Set<string>();
            const parameterFile = args.parameterFile ?? options.parameterFile, parameterSet = args.parameterSet ?? options.parameterSet;
            if (parameterFile && parameterSet) {
              let saved: unknown;
              try { saved = JSON.parse(decodeScadSource(await readFile(parameterFile))); }
              catch (error) {
                context.signal.throwIfAborted();
                if (!(error instanceof SyntaxError) && !(error && typeof error === "object" && "code" in error && error.code === "ENOENT")) throw error;
                await diagnostics(`ERROR: Cannot open Parameter Set '${parameterFile}': ${error instanceof Error ? error.message : String(error)}\n`);
              }
              if (saved && typeof saved === "object" && "parameterSets" in saved && saved.parameterSets && typeof saved.parameterSets === "object"
                && Object.hasOwn(saved.parameterSets, parameterSet)) {
                const values: unknown = (saved.parameterSets as Record<string, unknown>)[parameterSet];
                if (values && typeof values === "object" && !Array.isArray(values)) {
                  const customizer = await customizerDefinitions(source, values as Record<string, unknown>, { ...limits, maxSourceBytes: limits.maxInputBytes, filename,
                    defines: options.defines ?? {}, definitions, signal: context.signal });
                  definitions += "\n" + customizer.definitions;
                  parameterValues = customizer.values;
                  for (const warning of customizer.warnings) parameterWarnings.add(warning);
                  if (!args.quiet) for (const warning of customizer.warnings) await diagnostics(`WARNING: ${warning}\n`);
                  if (args.hardwarnings && customizer.warnings.length) throw new Error("stopped because --hardwarnings is enabled");
                }
              }
            }
            if (outputs.some(output => output.format === "ast")) {
              const pending: Diagnostic[] = [];
              let diagnosticBytes = 0;
              try {
                ast = await exportSyntax(source, definitions, options.defines ?? {}, { ...limits, filename,
                  maxSourceBytes: limits.maxInputBytes, maxOutputBytes: limits.maxOutputBytes - outputBytes, signal: context.signal,
                  onDiagnostic(diagnostic) {
                    if (!outputs.every(output => output.format === "ast")) return;
                    if (!args.quiet) {
                      diagnosticBytes += new TextEncoder().encode(`${diagnostic.severity.toUpperCase()}: ${diagnostic.message} in file ${diagnostic.location.file}, line ${diagnostic.location.line}\n`).length;
                      if (diagnosticBytes > limits.maxOutputBytes - outputBytes) throw new RangeError("output byte limit exceeded");
                      pending.push(diagnostic);
                    }
                    if (args.hardwarnings) throw hardWarning;
                  }
                });
              } finally {
                if (!args.quiet) for (const diagnostic of pending) await diagnostics(`${diagnostic.severity.toUpperCase()}: ${diagnostic.message} in file ${diagnostic.location.file}, line ${diagnostic.location.line}\n`);
              }
            }
            // Evaluate at most once per mode, sharing input reads and output accounting.
            for (const preview of new Set(outputs.filter(output => output.format !== "ast").map(output => output.preview))) {
              let geometry: Geometry | undefined, previewGeometry: PreviewGeometry | undefined, echoes = "", csg = "", parameters = "";
              const pendingDiagnostics: Uint8Array[] = [];
              let diagnosticBytes = 0;
              const queueDiagnostic = (text: string): void => {
                const bytes = new TextEncoder().encode(text);
                if (bytes.length > limits.maxOutputBytes - outputBytes - diagnosticBytes) throw new RangeError("output byte limit exceeded");
                diagnosticBytes += bytes.length;
                pendingDiagnostics.push(bytes);
              };
              const onDiagnostic = (diagnostic: Diagnostic): void => {
                if (!args.quiet) queueDiagnostic(`${diagnostic.severity.toUpperCase()}: ${diagnostic.message} in file ${diagnostic.location.file}, line ${diagnostic.location.line}\n`);
                if (args.hardwarnings) throw hardWarning;
              };
              const flushDiagnostics = async (): Promise<void> => {
                for (const bytes of pendingDiagnostics) await write(bytes, "-", context.stderr);
                pendingDiagnostics.length = 0;
                diagnosticBytes = 0;
              };
              let evaluation;
              try {
                if (outputs.some(output => output.preview === preview && output.format === "param")) parameters = JSON.stringify(await extractParameters(source, {
                  ...limits, maxSourceBytes: limits.maxInputBytes, filename, defines: options.defines ?? {}, definitions: schemaDefinitions,
                  values: parameterValues, ...(args.title !== undefined ? { title: args.title } : {}), signal: context.signal,
                  onDiagnostic(diagnostic) {
                    // Evaluation reports syntax diagnostics; preset loading may already report adjusted bounds.
                    if (diagnostic.message.startsWith('Parameter "') && !parameterWarnings.has(diagnostic.message)) onDiagnostic(diagnostic);
                  }
                }));
                evaluation = await evaluateScad(source, { ...limits, maxSourceBytes: limits.maxInputBytes, filename, readFile, libraryPaths,
                  defines: options.defines ?? {}, checkParameters: args.checkParameters ?? options.checkParameters ?? true,
                  checkParameterRanges: args.checkParameterRanges ?? options.checkParameterRanges ?? false, preview, time: frame / frameCount, definitions, signal: context.signal, onDiagnostic,
                  onEcho(echo) {
                    if (!args.quiet) {
                      echoes += `${echo.text}\n`;
                      if (!args.outputs.some(output => output.format === "echo")) queueDiagnostic(`${echo.text}\n`);
                    }
                  }
                });
              } catch (error) {
                context.signal.throwIfAborted();
                if (!outputs.every(output => output.format === "param" || output.format === "ast") || !(error instanceof ScadEvaluationError)
                  || !error.message.startsWith(`${error.location.file}:${error.location.line}:${error.location.column}: Assertion failed`)) throw error;
                queueDiagnostic(`ERROR: ${error.message}\n`);
              } finally { await flushDiagnostics(); }
              check();
              if (outputs.some(output => output.preview === preview && output.format === "csg"))
                csg = await exportCsg(evaluation!.scene, { ...limits, filename, maxOutputBytes: limits.maxOutputBytes - outputBytes, signal: context.signal });
              if (outputs.some(output => output.preview === preview && output.format !== "echo" && output.format !== "csg" && output.format !== "param" && output.format !== "ast")) {
                try {
                  const geometryOptions = { ...limits, preview, csgLimit: args.csgLimit ?? options.csgLimit ?? 100_000, maxAssetBytes: limits.maxInputBytes, maxAssetFiles: limits.maxFiles, fonts: evaluation!.fonts, readFile, signal: context.signal, onDiagnostic };
                  if (preview && thrownTogether) previewGeometry = await buildGeometry(evaluation!.scene, { ...geometryOptions, preview: "throwntogether" });
                  else geometry = await buildGeometry(evaluation!.scene, geometryOptions);
                } finally { await flushDiagnostics(); }
                if (!previewGeometry) geometry ??= { dimension: 3, vertices: [], faces: [] };
              }
              modes.set(preview, { previewGeometry, geometry, echoes, csg, parameters });
            }
          } catch (error) {
            context.signal.throwIfAborted(); if (hostFailure) throw hostFailure.reason;
            if (!args.quiet || error !== hardWarning) await writeBytes(context.stderr, new TextEncoder().encode(`openscad: ${error instanceof Error ? error.message : String(error)}\n`), context.signal);
            return { exitCode: 1 };
          }
          for (const output of outputs) {
            targetFiles.add(output.filename);
            if (output.format === "ast") {
              try { await write(new TextEncoder().encode(ast), output.filename); }
              catch (error) {
                context.signal.throwIfAborted(); if (hostFailure) throw hostFailure.reason;
                await writeBytes(context.stderr, new TextEncoder().encode(`openscad: ${error instanceof Error ? error.message : String(error)}\n`), context.signal);
                return { exitCode: 1 };
              }
              continue;
            }
            const { geometry, previewGeometry, echoes, csg, parameters } = modes.get(output.preview)!;
            const model = previewGeometry ?? geometry;
            let bytes: Uint8Array;
            let camera: Camera | undefined;
            try {
              check();
              if (geometry && output.format !== "png" && output.format !== "html" && output.format !== "echo" && output.format !== "csg" && output.format !== "param"
                && (geometry.dimension === 3 ? !geometry.faces.length : !geometry.contours.length)) {
                if (!args.quiet) await diagnostics("openscad: top level object is empty\n");
                return { exitCode: 1 };
              }
              const controls = { ...limits, maxOutputBytes: limits.maxOutputBytes - outputBytes, signal: context.signal };
              if (output.format === "png" || output.format === "pov" || output.format === "html" && (args.camera || args.projection || options.camera || args.viewAll || options.viewAll))
                camera = imageCamera(model!, { ...args, viewAll: args.viewAll ?? options.viewAll ?? false, autoCenter: args.autoCenter ?? options.autoCenter ?? false }, options.camera);
              if (output.format === "echo") bytes = new TextEncoder().encode(echoes);
              else if (output.format === "param") bytes = new TextEncoder().encode(parameters);
              else if (output.format === "csg") bytes = new TextEncoder().encode(csg);
              else if (output.format === "png") bytes = encodePng(await renderImage(model!, { ...controls, edges: args.edges ?? options.edges ?? false, axes: args.axes ?? options.axes ?? false, scales: args.scales ?? options.scales ?? false, lighting: output.preview || model!.dimension === 3, width: args.width, height: args.height, ...imageColors(args.colorScheme ?? options.colorScheme, model!.dimension, output.preview), ...(camera ? { camera } : {}) }), controls.maxOutputBytes);
              else if (output.format === "html") bytes = new TextEncoder().encode(await exportHtml(model!, { ...controls, edges: args.edges ?? options.edges ?? false, axes: args.axes ?? options.axes ?? false, scales: args.scales ?? options.scales ?? false, lighting: output.preview || model!.dimension === 3, ...imageColors(args.colorScheme ?? options.colorScheme, model!.dimension, output.preview), ...(camera ? { camera } : {}), ...(args.title !== undefined ? { title: args.title } : {}) }));
              else bytes = await exportGeometry(geometry!, { ...controls, format: output.format, ...(camera ? { camera } : {}), ...(args.title !== undefined ? { title: args.title } : {}), pdf: {
                filename: args.input === "-" ? "stdin.scad" : args.input.split("/").at(-1)!, ...options.pdf,
                ...(args.title !== undefined ? { title: args.title } : {}), ...args.pdf
              }, svg: { ...options.svg, ...args.svg } });
              if (bytes.length > controls.maxOutputBytes) throw new RangeError("output byte limit exceeded");
            } catch (error) {
              context.signal.throwIfAborted(); if (hostFailure) throw hostFailure.reason;
              await writeBytes(context.stderr, new TextEncoder().encode(`openscad: ${error instanceof Error ? error.message : String(error)}\n`), context.signal);
              return { exitCode: 1 };
            }
            await write(bytes, output.filename, context.stdout, output.format === "echo" && frame > firstFrame);
            if (model && !["echo", "csg", "param"].includes(output.format) && (summaryFile || summaryFields.length && !args.quiet)) {
              try {
                check();
                if (!camera && output.format !== "html") {
                  const settings = { ...args, viewAll: false, autoCenter: false };
                  if (!args.camera && !options.camera) settings.camera = [0, 0, 0, 55, 0, 25, 140];
                  camera = imageCamera(model, settings, options.camera);
                }
                const rotation = args.camera?.length === 7 ? args.camera.slice(3, 6) : !args.camera && !options.camera ? [55, 0, 25] : undefined;
                const summary = await createSummary(output.preview ? undefined : geometry, summaryFields, { ...limits, signal: context.signal, started,
                  ...(camera ? { camera } : {}), ...(rotation ? { rotation } : {}),
                  cache: { entries: files.size, bytes: [...files.values()].reduce((sum, bytes) => sum + bytes.length, 0), max_size: limits.maxInputBytes } });
                const text = summaryFile ? JSON.stringify(summary) : summaryText(summary);
                await write(new TextEncoder().encode(text), summaryFile ?? "-", summaryFile ? context.stdout : context.stderr);
              } catch (error) {
                context.signal.throwIfAborted(); if (hostFailure) throw hostFailure.reason;
                await writeBytes(context.stderr, new TextEncoder().encode(`openscad: ${error instanceof Error ? error.message : String(error)}\n`), context.signal);
                return { exitCode: 1 };
              }
            }
          }
        }
        if (args.dependencies) {
          const escape = (path: string): string => path.replaceAll("\\", "\\\\").replaceAll("$", "$$").replaceAll("#", "\\#").replaceAll(" ", "\\ ").replaceAll(":", "\\:");
          const targets = [...targetFiles].map(escape).join(" ");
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
