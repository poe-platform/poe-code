import { SvgMemory } from "./memory.js";
import { scopeFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { commandRuntimeIdentity, getCommandArguments, type CommandDefinition, type VirtualShellPlugin } from "safe-bash-contracts";
import { InputByteBudget, writeBytes } from "safe-bash-contracts/io";
import { resolvePath } from "safe-bash-contracts/path";
import { createOutputOperation } from "safe-bash-contracts/output";
import { writeFileOutput } from "safe-bash-contracts/filesystem-output-budget";
import type { SvgRenderOptions } from "safe-bash-svg-engine";
import { inheritYieldCheckpoint, registerInternalYieldCheckpoint, runInternalYieldCheckpoint } from "safe-bash-contracts/yield";

function isDecimal(value: string): boolean {
  let i = value[0] === "+" || value[0] === "-" ? 1 : 0;
  let digits = 0;
  while (value[i] !== undefined && value[i]! >= "0" && value[i]! <= "9") { i++; digits++; }
  if (value[i] === ".") {
    i++;
    while (value[i] !== undefined && value[i]! >= "0" && value[i]! <= "9") { i++; digits++; }
  }
  if (digits === 0) return false;
  if (value[i] === "e" || value[i] === "E") {
    i++;
    if (value[i] === "+" || value[i] === "-") i++;
    const start = i;
    while (value[i] !== undefined && value[i]! >= "0" && value[i]! <= "9") i++;
    if (i === start) return false;
  }
  return i === value.length;
}

/** Caller opt-in quotas; omitted values and Infinity impose no quota. */
export interface RsvgConvertLimits { readonly maxInputBytes: number; readonly maxElementBytes?: number; readonly maxNodes: number; readonly maxPixels: number }
export interface RsvgConvertCommandsOptions { readonly limits?: Partial<RsvgConvertLimits>; readonly replace?: boolean }
export function createRsvgConvertCommand(options: RsvgConvertCommandsOptions = {}): CommandDefinition {
  const maxInputBytes = InputByteBudget.limit(options.limits?.maxInputBytes ?? Infinity);
  const maxElementBytes = InputByteBudget.limit(options.limits?.maxElementBytes ?? Infinity);
  const maxNodes = InputByteBudget.limit(options.limits?.maxNodes ?? Infinity);
  const maxPixels = InputByteBudget.limit(options.limits?.maxPixels ?? Infinity);
  return { name: "rsvg-convert", runtimeIdentity: commandRuntimeIdentity, async execute(context) {
    context.checkBudget?.();
    const operation = createOutputOperation(context, { write: async () => {} });
    let budgetFailure: { reason: unknown } | undefined;
    const checkBudget = () => {
      if (budgetFailure) throw budgetFailure.reason;
      try { context.checkBudget?.(); }
      catch (reason) { budgetFailure = { reason }; throw reason; }
    };
    inheritYieldCheckpoint(context.signal, operation.signal);
    registerInternalYieldCheckpoint(operation.signal, () => {
      runInternalYieldCheckpoint(context.signal);
      checkBudget();
    });
    const memory = new SvgMemory(context.memoryBudget);
    return new InputByteBudget(maxInputBytes, context.inputBudget).run({ ...context, signal: operation.signal }, async context => {
      const inputFs = scopeFuseFileSystem(context.fs, checkBudget, operation.signal);
      try {
        const renderOptions: { -readonly [K in keyof SvgRenderOptions]: SvgRenderOptions[K] } = {};
        const args = getCommandArguments(context).args; let format = "png"; let output: string | undefined; const inputs: string[] = []; let stylesheet: string | undefined; let positional = false;
        const diagnostic = async (message: string) => { await writeBytes(context.stderr, new TextEncoder().encode(`rsvg-convert: ${message}\n`), operation.signal); return { exitCode: 1 }; };
        const lengths = { "-w": "width", "--width": "width", "-h": "height", "--height": "height", "--page-width": "pageWidth", "--page-height": "pageHeight", "--left": "left", "--top": "top", "-b": "backgroundColor", "--background-color": "backgroundColor" } as const;
        const strings = { "-i": "exportId", "--export-id": "exportId", "-l": "acceptLanguage", "--accept-language": "acceptLanguage" } as const;
        const numbers = { "-d": "dpiX", "--dpi-x": "dpiX", "-p": "dpiY", "--dpi-y": "dpiY", "-z": "zoom", "--zoom": "zoom", "-x": "xZoom", "--x-zoom": "xZoom", "-y": "yZoom", "--y-zoom": "yZoom" } as const;
        const valueOptions: Readonly<Record<string, string>> = { "-f": "format", "--format": "format", "-o": "output", "--output": "output", "-s": "stylesheet", "--stylesheet": "stylesheet", ...lengths, ...strings, ...numbers };
        const seenOptions = new Set<string>();
        for (let i = 0; i < args.length; i++) {
          checkBudget();
          const arg = args[i]!;
          if (!positional && arg === "--") { positional = true; continue; }
          if (!positional && (arg === "--version" || arg === "-v")) {
            await writeBytes(operation.child(context.stdout).output, new TextEncoder().encode("rsvg-convert (Safe Bash; librsvg 2.54 option compatibility)\n"), operation.signal);
            return { exitCode: 0 };
          }
          if (!positional && (arg === "--help" || arg === "-?")) {
            await writeBytes(operation.child(context.stdout).output, new TextEncoder().encode(
              "Usage: rsvg-convert [-f pdf|png|ps|eps|svg] [-o OUTPUT] [OPTIONS] [INPUT...]\n" +
              "  -w, --width LENGTH       -h, --height LENGTH\n" +
              "  -z, --zoom NUMBER        -x, --x-zoom NUMBER  -y, --y-zoom NUMBER\n" +
              "  -d, --dpi-x NUMBER       -p, --dpi-y NUMBER\n" +
              "  -a, --keep-aspect-ratio  Fit within the requested size\n" +
              "  --page-width LENGTH     --page-height LENGTH\n" +
              "  --left LENGTH           --top LENGTH\n" +
              "  -b, --background-color COLOR\n" +
              "  -i, --export-id ID       Export one SVG object\n" +
              "  -s, --stylesheet FILE   Apply a user CSS stylesheet\n" +
              "  -l, --accept-language LANGUAGES\n" +
              "  --keep-image-data       --no-keep-image-data\n" +
              "  -v, --version\n" +
              "Lengths accept px, in, cm, mm, pt and pc. Default DPI: 96.\n"
            ), operation.signal); return { exitCode: 0 };
          }
          if (!positional && (arg === "-a" || arg === "--keep-aspect-ratio")) { renderOptions.keepAspectRatio = true; continue; }
          if (!positional && (arg === "--keep-image-data" || arg === "--no-keep-image-data")) { renderOptions.keepImageData = arg === "--keep-image-data"; continue; }
          if (!positional && arg.startsWith("-") && arg !== "-") {
            const equals = arg.startsWith("--") ? arg.indexOf("=") : -1;
            const attached = !arg.startsWith("--") && arg.length > 2;
            const name = attached ? arg.slice(0, 2) : equals < 0 ? arg : arg.slice(0, equals);
            if (!Object.hasOwn(valueOptions, name)) return diagnostic(`unsupported option ${attached ? arg : name}`);
            const identity = valueOptions[name]!;
            if (seenOptions.has(identity)) return diagnostic(`option ${name} cannot be used multiple times`);
            seenOptions.add(identity);
            const value = attached ? arg.slice(2) : equals < 0 ? args[++i] : arg.slice(equals + 1);
            if (value === undefined || value === "") return diagnostic(`missing value for ${name}`);
            if (name === "-f" || name === "--format") format = value.toLowerCase();
            else if (name === "-o" || name === "--output") output = value;
            else if (name === "-s" || name === "--stylesheet") stylesheet = value;
            else if (Object.hasOwn(strings, name)) renderOptions[strings[name as keyof typeof strings]] = value;
            else if (Object.hasOwn(lengths, name)) renderOptions[lengths[name as keyof typeof lengths]] = value;
            else {
              if (!isDecimal(value)) return diagnostic(`invalid value for ${name}`);
              const number = Number(value);
              if (!Number.isFinite(number) || number <= 0) return diagnostic(`invalid value for ${name}`);
              renderOptions[numbers[name as keyof typeof numbers]] = number;
            }
            continue;
          }
          inputs.push(arg);
        }
        if (format !== "pdf" && format !== "png" && format !== "ps" && format !== "eps" && format !== "svg") return diagnostic(`unsupported format ${format}`);
        if (inputs.length > 1 && (format === "png" || format === "svg")) return diagnostic(`multiple inputs are not supported for ${format}`);
        const sources: string[] = [];
        for (const input of inputs.length ? inputs : ["-"]) {
          sources.push(await memory.read({ ...context, fs: inputFs }, input === "-" ? undefined : input, maxInputBytes, operation.signal));
        }
        if (renderOptions.acceptLanguage === undefined) {
          const locale = context.env.LANGUAGE || context.env.LC_ALL || context.env.LC_MESSAGES || context.env.LANG;
          if (locale) renderOptions.acceptLanguage = locale.split(":").map(value => value.split(".")[0]!.split("@")[0]!.replaceAll("_", "-")).map(value => value === "C" || value === "POSIX" ? "en" : value).join(",");
        }
        if (context.env.SOURCE_DATE_EPOCH !== undefined) renderOptions.sourceDateEpoch = context.env.SOURCE_DATE_EPOCH;
        if (stylesheet !== undefined) renderOptions.stylesheet = await memory.read({ ...context, fs: inputFs }, stylesheet, maxInputBytes, operation.signal);
        let rendered: Uint8Array;
        try { rendered = await (await import("safe-bash-svg-engine")).renderSvgDocument(sources, format, { ...renderOptions, signal: operation.signal, maxNodes, maxPixels, maxInputBytes, maxElementBytes, onAllocation: bytes => { memory.reserve(bytes); } }); }
        catch (error) { memory.throwIfRefused(); if (budgetFailure) throw budgetFailure.reason; operation.signal.throwIfAborted(); return diagnostic(error instanceof Error ? error.message : "invalid SVG"); }
        checkBudget();
        if (output && output !== "-") await writeFileOutput(context, rendered, data => writeFuseFile(context.fs, resolvePath(context.cwd, output!), data, { signal: operation.signal }));
        else await writeBytes(operation.child(context.stdout).output, rendered, operation.signal);
        return { exitCode: 0 };
      } finally { await inputFs.destroy(); }
    }).catch(async error => {
      memory.throwIfRefused();
      if (budgetFailure) throw budgetFailure.reason;
      context.signal.throwIfAborted();
      await writeBytes(context.stderr, new TextEncoder().encode(`rsvg-convert: ${error instanceof Error ? error.message : String(error)}\n`), context.signal);
      return { exitCode: 1 };
    }).finally(async () => { try { await operation.close(); } finally { memory.close(); } });
  } };
}
export function createRsvgConvertCommands(options: RsvgConvertCommandsOptions = {}): readonly CommandDefinition[] { return [createRsvgConvertCommand(options)]; }
export function rsvgConvertCommands(options: RsvgConvertCommandsOptions = {}): VirtualShellPlugin {
  const commands = createRsvgConvertCommands(options);
  return { name: "rsvg-convert", setup(host) { for (const command of commands) host.commands.register(command, { replace: options.replace ?? false }); } };
}
