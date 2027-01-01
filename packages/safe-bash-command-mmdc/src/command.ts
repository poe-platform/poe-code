import { dirname, relativePath } from "safe-bash-contracts/path";
import { findMermaidFencesSteps, isMarkdownPath, markdownImage } from "./markdown.js";
import { yieldTurn } from "safe-bash-contracts/yield";
import { inheritYieldCheckpoint } from "safe-bash-contracts/yield";
import { drainWork, runWork } from "./work.js";
import { clearMmdcFontCaches } from "./font.js";
import { parseMermaidSteps } from "./parser.js";
import { layoutMermaidSteps } from "./layout.js";
import { rasterizeSceneSteps } from "./raster.js";
import { encodeRgbaToPngSteps } from "./png.js";
import { writeFileOutput } from "safe-bash-contracts/filesystem-output-budget";
import { mergeSourceConfig } from "./scanner.js";
import {
  commandRuntimeIdentity,
  getCommandArguments,
  type CommandContext,
  type CommandDefinition
} from "safe-bash-contracts/command";
import { FsError } from "safe-bash-contracts/errors";
import { readFuseFileStream, resolveFusePath, resolveFuseParent, scopeFuseFileSystem } from "@poe-code/safe-fs/runtime-core";
import type { FuseEntry } from "@poe-code/safe-fs";
import { writeBytes } from "safe-bash-contracts/io";
import { createOutputOperation, type OutputOperation } from "safe-bash-contracts/output";
import type { VirtualShellPlugin } from "safe-bash-contracts/plugin";
import { shellValueByteLength } from "safe-bash-contracts/value";
import {
  MMDC_HELP_TEXT,
  MMDC_VERSION,
  parseMmdcArguments,
  type MmdcOutputFormat
} from "./arguments.js";
import {
  admitMermaidLimits,
  defaultMermaidLimits,
  MermaidBudget,
  MermaidError,
  type MermaidAccounting,
  type MermaidSequenceConfig,
  type MermaidGanttConfig,
  type MermaidPngRenderOptions,
  type MermaidPngResult,
  type MermaidRenderOptions,
  type MermaidSvgResult,
  type MermaidThemeMode,
  type MermaidThemeTokens,
  type MmdcSettings
} from "./contracts.js";
import { verifySceneGeometry } from "./geometry.js";
import { serializeSceneToSvgSteps } from "./svg.js";
import { snapshotMmdcSettings } from "./settings.js";

const encoder = new TextEncoder();
const fatalUtf8Decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false });

export interface MmdcRunOptions extends MmdcSettings {
  readonly mermaidConfig?: Readonly<Record<string, unknown>> | undefined;
  readonly svgId?: string | undefined;
  readonly argv?: readonly string[] | undefined;
  readonly input?: string | undefined;
  readonly output?: string | undefined;
  readonly outputFormat?: MmdcOutputFormat | undefined;
  readonly themeMode?: MermaidThemeMode | undefined;
  readonly width?: number | undefined;
  readonly height?: number | undefined;
  readonly scale?: number | undefined;
  readonly backgroundColor?: string | undefined;
  readonly configFile?: string | undefined;
  readonly artefacts?: string | undefined;
  readonly quiet?: boolean | undefined;
  /** Fit a single PDF page to the viewport instead of using Letter paper. */
  readonly pdfFit?: boolean | undefined;
  readonly help?: boolean | undefined;
  readonly version?: boolean | undefined;
}

export interface MmdcResult {
  readonly exitCode: 0 | 1 | 2;
  readonly error?: MermaidError | FsError | undefined;
  readonly accounting: MermaidAccounting;
}

export type MmdcPlugin = VirtualShellPlugin & readonly CommandDefinition[];

function normalizeVfsPath(cwd: string, target: string): string {
  const combined = target.startsWith("/") ? target : `${cwd}/${target}`;
  const parts = combined.split("/");
  const stack: string[] = [];
  for (const part of parts) {
    if (!part || part === ".") continue;
    if (part === "..") {
      stack.pop();
    } else {
      stack.push(part);
    }
  }
  return "/" + stack.join("/");
}

function parseMermaidConfig(parsed: unknown): {
  readonly sequence?: MermaidSequenceConfig | undefined;
  readonly gantt?: MermaidGanttConfig | undefined;
  readonly themeMode?: MermaidThemeMode | undefined;
  readonly lightOverrides?: Partial<MermaidThemeTokens> | undefined;
  readonly darkOverrides?: Partial<MermaidThemeTokens> | undefined;
  readonly rankGap?: number | undefined;
  readonly nodeGap?: number | undefined;
  readonly wrappingWidth?: number | undefined;
  readonly padding?: number | undefined;
  readonly width?: number | undefined;
  readonly height?: number | undefined;
  readonly scale?: number | undefined;
  readonly backgroundColor?: string | undefined;
} {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new MermaidError("E_CONFIG", "Configuration file must contain a JSON object");
  }
  const obj = parsed as Record<string, unknown>;
  const allowed = new Set([
    "theme",
    "rankGap",
    "nodeGap",
    "padding",
    "width",
    "height",
    "scale",
    "backgroundColor",
    "flowchart",
    "themeVariables",
    "sequence",
    "gantt",
    "fontFamily",
    "fontSize"
  ]);
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      throw new MermaidError("E_CONFIG", `Unknown configuration key '${key}'`);
    }
  }

  let themeMode: MermaidThemeMode | undefined;
  let lightOverrides: Partial<MermaidThemeTokens> | undefined;
  let darkOverrides: Partial<MermaidThemeTokens> | undefined;

  if (obj.theme !== undefined) {
    if (typeof obj.theme === "string") {
      if (!["light", "dark", "default", "neutral", "forest", "base"].includes(obj.theme)) {
        throw new MermaidError("E_CONFIG", `Unsupported theme '${obj.theme}' in config file`);
      }
      themeMode = obj.theme as MermaidThemeMode;
    } else if (obj.theme && typeof obj.theme === "object" && !Array.isArray(obj.theme)) {
      const tObj = obj.theme as Record<string, unknown>;
      for (const k of Object.keys(tObj)) {
        if (k !== "mode" && k !== "light" && k !== "dark") {
          throw new MermaidError("E_CONFIG", `Unknown theme configuration key '${k}'`);
        }
      }
      if (tObj.mode !== undefined) {
        if (typeof tObj.mode !== "string" || !["light", "dark", "default", "neutral", "forest", "base"].includes(tObj.mode)) {
          throw new MermaidError("E_CONFIG", `Unsupported theme mode '${String(tObj.mode)}'`);
        }
        themeMode = tObj.mode as MermaidThemeMode;
      }
      for (const key of ["light", "dark"]) {
        if (tObj[key] !== undefined && (!tObj[key] || typeof tObj[key] !== "object" || Array.isArray(tObj[key]))) {
          throw new MermaidError("E_CONFIG", `Theme configuration '${key}' must be an object`);
        }
      }
      if (tObj.light && typeof tObj.light === "object") {
        lightOverrides = tObj.light as Partial<MermaidThemeTokens>;
      }
      if (tObj.dark && typeof tObj.dark === "object") {
        darkOverrides = tObj.dark as Partial<MermaidThemeTokens>;
      }
    } else {
      throw new MermaidError("E_CONFIG", "Invalid 'theme' value in configuration file");
    }
  }

  const numField = (name: string): number | undefined => {
    const val = obj[name];
    if (val === undefined) return undefined;
    if (typeof val !== "number" || !Number.isFinite(val) || val <= 0) {
      throw new MermaidError("E_CONFIG", `Configuration '${name}' must be a positive number`);
    }
    return val;
  };

  const backgroundColor =
    obj.backgroundColor !== undefined
      ? typeof obj.backgroundColor === "string"
        ? obj.backgroundColor
        : (() => {
            throw new MermaidError("E_CONFIG", "Configuration 'backgroundColor' must be a string");
          })()
      : undefined;

  const flowchart = obj.flowchart ?? {};
  if (!flowchart || typeof flowchart !== "object" || Array.isArray(flowchart)) {
    throw new MermaidError("E_CONFIG", "Configuration 'flowchart' must be an object");
  }
  const flow = flowchart as Record<string, unknown>;
  for (const key of Object.keys(flow)) {
    if (!["rankSpacing", "nodeSpacing", "wrappingWidth", "diagramPadding"].includes(key)) {
      throw new MermaidError("E_CONFIG", `Unsupported flowchart configuration '${key}'`);
    }
    if (typeof flow[key] !== "number" || !Number.isFinite(flow[key]) || (flow[key] as number) <= 0) {
      throw new MermaidError("E_CONFIG", `Configuration 'flowchart.${key}' must be a positive number`);
    }
  }
  const variables = obj.themeVariables ?? {};
  if (!variables || typeof variables !== "object" || Array.isArray(variables)) {
    throw new MermaidError("E_CONFIG", "Configuration 'themeVariables' must be an object");
  }
  const variableTokens: Readonly<Record<string, readonly (keyof MermaidThemeTokens)[]>> = {
    primaryColor: ["surface", "surfaceAccent", "accentSurface"],
    primaryTextColor: ["text", "accentText"],
    primaryBorderColor: ["border", "accentBorder"],
    lineColor: ["edge"],
    textColor: ["text"],
    background: ["canvas"],
    noteBkgColor: ["noteSurface"],
    noteTextColor: ["noteText"],
    noteBorderColor: ["noteBorder"],
    secondaryColor: ["surfaceElevated"],
    secondaryTextColor: ["mutedText"],
    tertiaryColor: ["groupSurface"],
    clusterBkg: ["groupSurface", "groupHeaderSurface"],
    clusterBorder: ["groupBorder"],
    edgeLabelBackground: ["edgeLabelBackground"],
    actorBkg: ["surface"],
    actorBorder: ["border"],
    actorTextColor: ["text"],
    actorLineColor: ["borderStrong"],
    signalColor: ["edge"],
    signalTextColor: ["text"],
    activationBkgColor: ["activationSurface"]
  };
  const palette: Record<string, unknown> = {};
  for (const [key, value] of Object.entries({ ...(obj.fontFamily === undefined ? {} : { fontFamily: obj.fontFamily }),
    ...(obj.fontSize === undefined ? {} : { fontSize: obj.fontSize }), ...variables })) {
    if (key === "fontFamily") {
      if (typeof value !== "string" || !value.trim()) throw new MermaidError("E_CONFIG", "fontFamily must be a non-empty string");
      palette.fontFamily = value;
      continue;
    }
    if (key === "fontSize") {
      const size = typeof value === "string" && value.endsWith("px") ? Number(value.slice(0, -2)) : value;
      if (typeof size !== "number" || !Number.isFinite(size) || size <= 0) throw new MermaidError("E_CONFIG", "fontSize must be a positive number or pixel size");
      palette.fontSize = size;
      palette.secondaryFontSize = size;
      palette.lineHeight = size * 1.5;
      continue;
    }
    const tokens = variableTokens[key];
    if (!tokens) throw new MermaidError("E_CONFIG", `Unsupported theme variable '${key}'`);
    if (typeof value !== "string") throw new MermaidError("E_CONFIG", `Theme variable '${key}' must be a color string`);
    for (const token of tokens) palette[token] = value;
  }

  for (const [family, numeric, boolean, zero] of [
    ["sequence", ["actorMargin", "width", "height", "messageMargin", "actorFontSize", "messageFontSize", "noteFontSize"], ["mirrorActors", "showSequenceNumbers"], ["actorMargin", "messageMargin"]],
    ["gantt", ["barHeight", "barGap", "topPadding", "leftPadding", "fontSize"], [], ["barGap", "topPadding", "leftPadding"]]
  ] as const) {
    const config = obj[family];
    if (config === undefined) continue;
    if (!config || typeof config !== "object" || Array.isArray(config)) throw new MermaidError("E_CONFIG", `Configuration '${family}' must be an object`);
    for (const [key, value] of Object.entries(config)) {
      if ((numeric as readonly string[]).includes(key)) {
        if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || (value === 0 && !(zero as readonly string[]).includes(key))) {
          throw new MermaidError("E_CONFIG", `Invalid numeric configuration '${family}.${key}'`);
        }
      } else if ((boolean as readonly string[]).includes(key)) {
        if (typeof value !== "boolean") throw new MermaidError("E_CONFIG", `Configuration '${family}.${key}' must be a boolean`);
      } else {
        throw new MermaidError("E_CONFIG", `Unsupported ${family} configuration '${key}'`);
      }
    }
  }

  return {
    sequence: obj.sequence as MermaidSequenceConfig | undefined,
    gantt: obj.gantt as MermaidGanttConfig | undefined,
    themeMode,
    lightOverrides: { ...lightOverrides, ...palette },
    darkOverrides: { ...darkOverrides, ...palette },
    rankGap: numField("rankGap") ?? flow.rankSpacing as number | undefined,
    nodeGap: numField("nodeGap") ?? flow.nodeSpacing as number | undefined,
    wrappingWidth: flow.wrappingWidth as number | undefined,
    padding: numField("padding") ?? flow.diagramPadding as number | undefined,
    width: numField("width"),
    height: numField("height"),
    scale: numField("scale"),
    backgroundColor
  };
}

function resolveRenderOptions(options?: MermaidPngRenderOptions, sourceConfig?: Record<string, unknown>): MermaidPngRenderOptions | undefined {
  if (!sourceConfig && options?.mermaidConfig === undefined) return options;
  if (options?.mermaidConfig !== undefined) parseMermaidConfig(options.mermaidConfig);
  const config = parseMermaidConfig(mergeSourceConfig(sourceConfig ?? {}, options?.mermaidConfig ?? {}));
  return {
    ...options,
    sequence: config.sequence ?? options?.sequence,
    gantt: config.gantt ?? options?.gantt,
    theme: config.themeMode ?? options?.theme,
    rankGap: options?.rankGap ?? config.rankGap,
    nodeGap: options?.nodeGap ?? config.nodeGap,
    wrappingWidth: options?.wrappingWidth ?? config.wrappingWidth,
    width: options?.width ?? config.width,
    height: options?.height ?? config.height,
    padding: options?.padding ?? config.padding,
    scale: options?.scale ?? config.scale,
    backgroundColor: options?.backgroundColor ?? config.backgroundColor,
    settings: { ...options?.settings, theme: {
      ...options?.settings?.theme,
      light: { ...config.lightOverrides, ...options?.settings?.theme?.light },
      dark: { ...config.darkOverrides, ...options?.settings?.theme?.dark }
    } }
  };
}

export function* prepareSceneSteps(source: string, options?: MermaidPngRenderOptions) {
  yield;
  const hostCeiling = options?.settings?.limits
    ? admitMermaidLimits(options?.settings.limits, defaultMermaidLimits)
    : defaultMermaidLimits;
  const limits = admitMermaidLimits(options?.limits, hostCeiling);
  const budget = options?.budget ?? new MermaidBudget(limits, options?.signal);

  // Source copies, scanner text and labels retained through parsing and layout.
  budget.chargeMemoryBytes(source.length * 8);
  const doc = (yield* parseMermaidSteps(source, { budget, limits, signal: options?.signal }));
  options = resolveRenderOptions(options, doc.config);
  const style = options?.drawingStyle ?? options?.settings?.drawingStyle;
  if (doc.family === "flowchart" && style?.fontFamily?.split(",").some(f => f.trim().toLowerCase() === "cursive")) {
    // Reserve room for handwriting before wrapping labels and routing edges.
    const theme = options?.settings?.theme;
    const defaults = { fontSize: 15, lineHeight: 22, ...(typeof options?.theme === "object" ? options.theme : {}) };
    options = { ...options, settings: { ...options?.settings, theme: {
      ...theme, light: { ...defaults, ...theme?.light }, dark: { ...defaults, ...theme?.dark }
    } } };
  }
  const mergedDoc =
    options?.title !== undefined || options?.description !== undefined
      ? {
          ...doc,
          title: options?.title ?? doc.title,
          description: options?.description ?? doc.description
        }
      : doc;

  const scene = (yield* layoutMermaidSteps(mergedDoc, { ...options, budget, limits }));
  const check = verifySceneGeometry(scene);
  if (!check.ok) {
    throw new MermaidError(
      "E_LIMIT",
      `Scene geometry verification failed: ${check.violations[0] ?? "invalid geometry"}`
    );
  }
  return { scene, budget, renderOptions: options };
}

export function* renderMermaidSvgSteps(
  source: string,
  options?: MermaidRenderOptions
): Generator<void, MermaidSvgResult, void> {
  const { scene, budget } = yield* prepareSceneSteps(source, options);
  // XML escaping plus retained fragments and the joined output text.
  budget.chargeMemoryBytes(source.length * 32);
  const svg = yield* serializeSceneToSvgSteps(
    scene, budget, options?.svgId, options?.drawingStyle ?? options?.settings?.drawingStyle
  );

  return {
    svg,
    width: scene.width,
    height: scene.height,
    naturalBounds: scene.naturalBounds,
    title: scene.title,
    description: scene.description,
    family: scene.family,
    accounting: budget.snapshot()
  };
}

export function renderMermaidSvg(source: string, options?: MermaidRenderOptions): MermaidSvgResult {
  return drainWork(renderMermaidSvgSteps(source, options));
}

export function* renderMermaidPngSteps(
  source: string,
  options?: MermaidPngRenderOptions
): Generator<void, MermaidPngResult, void> {
  const { scene, budget, renderOptions } = yield* prepareSceneSteps(source, options);
  const scale = renderOptions?.scale ?? 1;
  const raster = yield* rasterizeSceneSteps(scene, { scale, budget });
  clearMmdcFontCaches();
  if (typeof (globalThis as { gc?: () => void }).gc === "function") {
    try { (globalThis as { gc?: () => void }).gc!(); } catch { /* Optional collection must not change rendering results. */ }
  }
  const png = yield* encodeRgbaToPngSteps(raster.rgba, raster.width, raster.height, budget);

  return {
    png,
    width: raster.width,
    height: raster.height,
    scale: raster.scale,
    naturalBounds: scene.naturalBounds,
    title: scene.title,
    description: scene.description,
    family: scene.family,
    accounting: budget.snapshot()
  };
}

export function renderMermaidPng(source: string, options?: MermaidPngRenderOptions): MermaidPngResult {
  return drainWork(renderMermaidPngSteps(source, options));
}

async function readInputBytes(
  input: AsyncIterable<Uint8Array>,
  maxBytes: number,
  signal: AbortSignal,
  chargeInput: (bytes: number) => void,
  budget: MermaidBudget
): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of input) {
    signal.throwIfAborted();
    total += chunk.byteLength;
    chargeInput(chunk.byteLength);
    if (total > maxBytes) {
      throw new MermaidError("E_LIMIT", "Input byte limit exceeded", { limit: "maxSourceBytes" });
    }
    budget.chargeMemoryBytes(chunk.byteLength);
    chunks.push(chunk.slice());
  }
  // The retained chunks coexist with the merged bytes and decoded UTF-16 text.
  budget.chargeMemoryBytes(total * 3);
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

export async function runMmdc(
  context: CommandContext,
  options: MmdcRunOptions = {}
): Promise<MmdcResult> {
  const snapSettings = snapshotMmdcSettings(options);
  const hostLimits = admitMermaidLimits(snapSettings.limits, defaultMermaidLimits);
  const controller = new AbortController();
  const signal = controller.signal;
  inheritYieldCheckpoint(context.signal, signal);
  const onContextAbort = (): void => controller.abort(context.signal.reason);
  const memoryReleases: (() => void)[] = [];
  const budget = new MermaidBudget(hostLimits, signal, () => {
    try {
      context.checkBudget?.();
    } catch (error) {
      // Owner refusals must bypass command diagnostics, including MermaidError/FsError.
      controller.abort(error);
      throw error;
    }
  }, bytes => {
    try {
      const release = context.memoryBudget?.reserve(bytes);
      if (release) memoryReleases.push(release);
    } catch (error) {
      controller.abort(error);
      throw error;
    }
  });
  const fs = scopeFuseFileSystem(context.fs, () => {}, signal);
  let inputBytes = 0;
  const chargeInput = (bytes: number): void => {
    inputBytes += bytes;
    context.inputBudget?.check(inputBytes);
  };

  let stdout: OutputOperation | undefined;
  let stderr: OutputOperation | undefined;
  let closing: Promise<void> | undefined;

  const cleanup = (): Promise<void> => {
    if (closing) return closing;
    closing = (async () => {
      controller.abort(new MermaidError("E_CANCELLED", "mmdc invocation closed"));
      context.signal.removeEventListener("abort", onContextAbort);
      await Promise.allSettled([stdout?.close(), stderr?.close()]);
      try { await fs.destroy(); } finally {
        for (const release of memoryReleases.splice(0).reverse()) release();
      }
    })();
    return closing;
  };
  context.registerCleanup?.(cleanup);

  try {
    context.signal.addEventListener("abort", onContextAbort, { once: true });
    if (context.signal.aborted) onContextAbort();
    budget.check();

    stdout = createOutputOperation({ signal }, context.stdout);
    stderr = createOutputOperation({ signal }, context.stderr);

    // Check typed options vs literal argv
    const typedOptionKeys = [
      "input",
      "output",
      "outputFormat",
      "themeMode",
      "width",
      "height",
      "scale",
      "backgroundColor",
      "configFile",
      "artefacts",
      "quiet",
      "pdfFit",
      "help",
      "version",
      "svgId",
      "mermaidConfig"
    ] as const;
    const hasTypedOptions = typedOptionKeys.some((k) => options[k] !== undefined);
    if (hasTypedOptions && options.argv !== undefined) {
      throw new MermaidError(
        "E_ARGUMENT",
        "Specify either literal 'argv' or typed MmdcRunOptions, not both"
      );
    }

    let argv: string[];
    if (hasTypedOptions) {
      argv = [];
      if (options.help) argv.push("--help");
      if (options.version) argv.push("--version");
      if (options.quiet) argv.push("--quiet");
      if (options.pdfFit) argv.push("--pdfFit");
      if (options.artefacts !== undefined) argv.push("-a", options.artefacts);
      if (options.input !== undefined) argv.push("-i", options.input);
      if (options.output !== undefined) argv.push("-o", options.output);
      if (options.outputFormat !== undefined) argv.push("-e", options.outputFormat);
      if (options?.themeMode !== undefined) argv.push("-t", options?.themeMode);
      if (options?.width !== undefined) argv.push("-w", String(options?.width));
      if (options?.height !== undefined) argv.push("-H", String(options?.height));
      if (options?.scale !== undefined) argv.push("-s", String(options?.scale));
      if (options?.backgroundColor !== undefined) argv.push("-b", options?.backgroundColor);
      if (options.configFile !== undefined) argv.push("-c", options.configFile);
      if (options.svgId !== undefined) argv.push("-I", options.svgId);
    } else if (options.argv !== undefined) {
      argv = [...options.argv];
    } else {
      const carrier = getCommandArguments(context);
      argv = [];
      for (let i = 0; i < carrier.args.length; i++) {
        const val = carrier.values[i]!;
        budget.chargeWork(shellValueByteLength(val) + 1);
        if (typeof val === "string") {
          argv.push(carrier.args[i]!);
        } else {
          try {
            argv.push(fatalUtf8Decoder.decode(carrier.bytes(i)));
          } catch {
            throw new MermaidError("E_ARGUMENT", "CLI arguments must be valid UTF-8");
          }
        }
      }
    }

    const parsedArgs = parseMmdcArguments(argv);

    if (parsedArgs.action === "help") {
      const bytes = encoder.encode(MMDC_HELP_TEXT);
      budget.chargeOutputBytes(bytes.byteLength);
      await writeBytes(stdout.output, bytes, signal);
      return { exitCode: 0, accounting: budget.snapshot() };
    }

    if (parsedArgs.action === "version") {
      const bytes = encoder.encode(`${MMDC_VERSION}\n`);
      budget.chargeOutputBytes(bytes.byteLength);
      await writeBytes(stdout.output, bytes, signal);
      return { exitCode: 0, accounting: budget.snapshot() };
    }

    // Load optional JSON config file from VFS
    if (options.mermaidConfig !== undefined && parsedArgs.configFile !== undefined) {
      throw new MermaidError("E_ARGUMENT", "Specify either mermaidConfig or configFile, not both");
    }
    let mermaidConfig = options.mermaidConfig;
    if (parsedArgs.configFile !== undefined) {
      const cfgPath = normalizeVfsPath(context.cwd, parsedArgs.configFile);
      const rawBytes = await readInputBytes(readFuseFileStream(fs, cfgPath, { signal, maxBytes: 65536 }), 65536, signal, chargeInput, budget);
      let cfgText: string;
      try {
        cfgText = fatalUtf8Decoder.decode(rawBytes);
      } catch {
        throw new MermaidError("E_CONFIG", "Configuration file must be valid UTF-8");
      }
      let config: unknown;
      budget.chargeMemoryBytes(cfgText.length * 8);
      try { config = JSON.parse(cfgText); } catch {
        throw new MermaidError("E_CONFIG", "Invalid JSON in configuration file");
      }
      parseMermaidConfig(config);
      mermaidConfig = config as Record<string, unknown>;
    }

    // Resolve and check VFS paths & alias protection before reading/writing
    const inPath =
      parsedArgs.input === "-" ? "-" : normalizeVfsPath(context.cwd, parsedArgs.input);
    const outPath =
      parsedArgs.output === "-" ? "-" : normalizeVfsPath(context.cwd, parsedArgs.output);

    const markdown = isMarkdownPath(parsedArgs.input);
    if (markdown && outPath === "-") throw new MermaidError("E_ARGUMENT", "Cannot use stdout with Markdown input");

    const prepareOutput = async (path: string) => {
      let destination: FuseEntry | undefined;
      let parent: Awaited<ReturnType<typeof resolveFuseParent>> | undefined;
      if (path !== "-") {
        if (inPath !== "-" && inPath === path) throw new MermaidError("E_IO", "Input and output file paths must be distinct");
        if (!fs.publish) throw new MermaidError("E_IO", "Filesystem does not support atomic file publication");
        parent = await resolveFuseParent(fs, path, { signal });
        try { destination = await fs.lookup(parent.ino, parent.name, { signal }); }
        catch (error) { if (!(error instanceof FsError) || error.code !== "ENOENT") throw error; }
        if (destination && destination.attr.type !== "file") throw new MermaidError("E_IO", "Output target must be a regular file");
        if (inPath !== "-" && destination) {
          const input = await resolveFusePath(fs, inPath, { signal });
          if (input.ino === destination.ino) throw new MermaidError("E_IO", "Input and output VFS entries must not alias the same file");
        }
        if (destination && destination.attr.revision === undefined) throw new FsError("ENOTSUP");
      }
      return { path, parent, destination };
    };

    // Read input UTF-8 bytes
    const rawInputBytes =
      await readInputBytes(inPath === "-" ? context.stdin : readFuseFileStream(fs, inPath, { signal }),
        hostLimits.maxSourceBytes, signal, chargeInput, budget);

    let sourceText: string;
    try {
      sourceText = fatalUtf8Decoder.decode(rawInputBytes);
    } catch {
      throw new MermaidError("E_SYNTAX", "Diagram input is not valid UTF-8", {
        span: { offset: 0, line: 1, column: 1 }
      });
    }

    // Yield before parse/layout so cancellation can be observed
    await yieldTurn(signal);
    signal.throwIfAborted();
    budget.check();

    const renderOptions: MermaidPngRenderOptions = {
      theme: parsedArgs.theme ?? snapSettings.theme?.mode ?? "light",
      settings: snapSettings,
      mermaidConfig,
      limits: hostLimits,
      signal,
      budget,
      width: parsedArgs.width,
      height: parsedArgs.height,
      scale: parsedArgs.scale,
      svgId: parsedArgs.svgId,
      backgroundColor: parsedArgs.backgroundColor
    };

    const fences = markdown ? await runWork(findMermaidFencesSteps(sourceText, budget), signal) : undefined;
    const documentOutput = !markdown || isMarkdownPath(outPath) ? await prepareOutput(outPath) : undefined;
    const diagrams = fences ?? [{ start: 0, end: sourceText.length, source: sourceText }];
    const targets = [];
    for (let index = 0; index < diagrams.length; index++) {
      if (!markdown) {
        targets.push(documentOutput!);
        continue;
      }
      const dot = outPath.lastIndexOf(".");
      const hasExtension = dot > outPath.lastIndexOf("/");
      const base = hasExtension ? outPath.slice(0, dot) : outPath;
      const extension = isMarkdownPath(outPath) || !hasExtension ? `.${parsedArgs.outputFormat}` : outPath.slice(dot);
      let path = `${base}-${index + 1}${extension}`;
      if (parsedArgs.artefacts) path = normalizeVfsPath(context.cwd, `${parsedArgs.artefacts}/${path.slice(path.lastIndexOf("/") + 1)}`);
      targets.push(await prepareOutput(path));
    }

    const publish = async (target: Awaited<ReturnType<typeof prepareOutput>>, bytes: Uint8Array) => {
      // Keep each file's publication atomic and observe cancellation before writing.
      await yieldTurn(signal);
      budget.check();
      if (target.path === "-") {
        await writeBytes(stdout!.output, bytes, signal);
      } else {
        await writeFileOutput({ signal, ...(context.registerCleanup ? { registerCleanup: context.registerCleanup } : {}) }, bytes, async data => {
          await fs.publish!(target.parent!.ino, target.parent!.name, (async function* () { yield data; })(), {
            expected: target.destination?.attr.revision ?? null, signal, maxBytes: hostLimits.maxOutputBytes,
            ancestors: target.parent!.ancestors,
          });
        });
      }
    };

    const report = async (message: string) => {
      if (!parsedArgs.quiet && outPath !== "-") {
        const bytes = encoder.encode(message + "\n");
        budget.chargeOutputBytes(bytes.byteLength);
        await writeBytes(stdout!.output, bytes, signal);
      }
    };
    if (markdown) await report(diagrams.length
      ? `Found ${diagrams.length} mermaid charts in Markdown input`
      : "No mermaid charts found in Markdown input");
    else await report("Generating single mermaid chart");

    const rewritten: string[] = [];
    let previous = 0;
    for (const [index, diagram] of diagrams.entries()) {
      let bytes: Uint8Array;
      let title: string | undefined;
      let description: string | undefined;
      const retainedMemory = memoryReleases.length;
      try {
        if (parsedArgs.outputFormat === "svg") {
          const result = await renderMermaidSvgAsync(diagram.source, renderOptions);
          budget.chargeMemoryBytes(result.svg.length * 3);
          bytes = encoder.encode(result.svg);
          ({ title, description } = result);
        } else if (parsedArgs.outputFormat === "pdf") {
          const result = await runWork((await import("./pdf.js")).renderMermaidPdfSteps(diagram.source, { ...renderOptions, pdfFit: parsedArgs.pdfFit }), signal);
          bytes = result.pdf;
          ({ title, description } = result);
        } else {
          const result = await renderMermaidPngAsync(diagram.source, renderOptions);
          bytes = result.png;
          ({ title, description } = result);
        }
        await publish(targets[index]!, bytes);
      } finally {
        // A published diagram is no longer retained while rendering the next fence.
        for (const release of memoryReleases.splice(retainedMemory).reverse()) release();
      }
      if (markdown) await report(` ✅ ./${relativePath(dirname(outPath), targets[index]!.path)}`);
      if (markdown && documentOutput) {
        const text = sourceText.slice(previous, diagram.start) + markdownImage(outPath, targets[index]!.path, title, description);
        budget.chargeOutputBytes(encoder.encode(text).byteLength);
        budget.chargeMemoryBytes(text.length * 2);
        rewritten.push(text);
        previous = diagram.end;
      }
    }
    if (markdown && documentOutput) {
      const tail = sourceText.slice(previous);
      budget.chargeOutputBytes(encoder.encode(tail).byteLength);
      budget.chargeMemoryBytes(tail.length * 2);
      rewritten.push(tail);
      budget.chargeMemoryBytes(rewritten.reduce((length, part) => length + part.length, 0) * 5);
      await publish(documentOutput, encoder.encode(rewritten.join("")));
      await report(` ✅ ${parsedArgs.output}`);
    }

    return {
      exitCode: 0,
      accounting: budget.snapshot()
    };
  } catch (error) {
    if (context.signal.aborted || signal.aborted) {
      throw error;
    }
    if (error instanceof MermaidError || error instanceof FsError) {
      const code = error instanceof MermaidError ? error.code : "E_IO";
      const exitCode: 1 | 2 = error instanceof MermaidError ? error.exitCode : 1;
      const spanInfo =
        error instanceof MermaidError && error.span
          ? ` (line ${error.span.line}, column ${error.span.column})`
          : "";
      const diagnosticLine = `mmdc: ${code}${spanInfo}: ${error.message}\n`;
      if (stderr) {
        try {
          await writeBytes(stderr.output, encoder.encode(diagnosticLine), signal);
        } catch {
          // Ignore secondary stderr write failure during error reporting
        }
      }
      return {
        exitCode,
        error,
        accounting: budget.snapshot()
      };
    }
    throw error;
  } finally {
    await cleanup();
    if (typeof (globalThis as { gc?: () => void }).gc === "function") {
      try { const gc = (globalThis as { gc?: () => void }).gc!; gc(); gc(); } catch { /* Optional collection must not change rendering results. */ }
    }
  }
}

export function createMmdcCommand(settings?: MmdcSettings): CommandDefinition {
  const captured = snapshotMmdcSettings(settings);
  return Object.freeze({
    name: "mmdc",
    runtimeIdentity: commandRuntimeIdentity,
    description: "Render Mermaid diagrams to SVG or PNG",
    execute(context: CommandContext) {
      return runMmdc(context, captured);
    }
  });
}

export const mmdcCommand: CommandDefinition = createMmdcCommand();

export function mmdcCommands(settings?: MmdcSettings): MmdcPlugin {
  const commands = createMmdcCommands(settings);
  const replace = settings?.replace ?? false;
  const plugin = Object.assign([...commands], {
    name: "mmdc-commands",
    setup(host: { commands: { register(cmd: CommandDefinition, opts?: { replace?: boolean }): void } }) {
      for (const command of commands) host.commands.register(command, { replace });
    }
  });
  return Object.freeze(plugin) as MmdcPlugin;
}

export type MmdcCommandsOptions = MmdcSettings;

export function createMmdcCommands(options: MmdcCommandsOptions = {}): readonly CommandDefinition[] {
  return Object.freeze([createMmdcCommand(options)]);
}

export async function renderMermaidPngAsync(source: string, options?: MermaidPngRenderOptions): Promise<MermaidPngResult> {
  return await runWork(renderMermaidPngSteps(source, options), options?.signal);
}

export async function renderMermaidSvgAsync(source: string, options?: MermaidRenderOptions): Promise<MermaidSvgResult> {
  return await runWork(renderMermaidSvgSteps(source, options), options?.signal);
}
