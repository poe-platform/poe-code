import { renderVega } from "vega-engine";
import {
  collectBytes, commandRuntimeIdentity, getCommandArguments, InputByteBudget, pathOf,
  readFuseFileStream, writeBytes, writeFileOutput, writeFuseFile,
  type CommandDefinition, type VirtualShellPlugin
} from "safe-bash-contracts";
import { dirname } from "safe-bash-contracts/path";
import { help, parseArguments, type VegaCommandName } from "./arguments.js";

export interface VegaLimits {
  readonly maxInputBytes: number;
  readonly maxOutputBytes: number;
  readonly maxFiles: number;
  readonly maxPixels: number;
  readonly maxOperations: number;
  readonly maxItems: number;
}

export interface VegaCommandsOptions {
  readonly replace?: boolean;
  readonly limits?: Partial<VegaLimits>;
}

const svgHeader = '<?xml version="1.0" encoding="utf-8"?>\n<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">\n';

function command(name: VegaCommandName, options: VegaCommandsOptions): CommandDefinition {
  const limits: VegaLimits = {
    maxInputBytes: 16 * 1024 * 1024, maxOutputBytes: 64 * 1024 * 1024,
    maxFiles: 256, maxPixels: 16_777_216, maxOperations: 10_000_000, maxItems: 1_000_000,
    ...options.limits
  };
  for (const [key, value] of Object.entries(limits)) {
    if (!Number.isSafeInteger(value) || value < 0) throw new RangeError(`${key} must be a nonnegative safe integer`);
  }
  return {
    name, description: "Render Vega charts as SVG, PNG, PDF or offline HTML", runtimeIdentity: commandRuntimeIdentity,
    async execute(context) {
      const encoder = new TextEncoder(), decoder = new TextDecoder("utf-8", { fatal: true });
      let hostFailure: { reason: unknown } | undefined;
      const check = (): void => {
        context.signal.throwIfAborted();
        try { context.checkBudget?.(); } catch (reason) { hostFailure = { reason }; throw reason; }
      };
      check();
      let output: Uint8Array, outputPath = "-";
      const diagnostics: Uint8Array[] = [];
      let diagnosticBytes = 0;
      try {
        const args = parseArguments(name, getCommandArguments(context).args);
        outputPath = args.output;
        if (args.help || args.version) {
          output = encoder.encode(args.help ? help(name) : `${name} (Safe Bash Vega) 0.0.1\n`);
          outputPath = "-";
        } else {
          if (outputPath === "-" && context.stdout.ownedOutput) {
            context = { ...context, signal: AbortSignal.any([context.signal, context.stdout.ownedOutput.consumerClosed]) };
          }
          check();
          const hostBudget = context.inputBudget;
          const inputBudget = new InputByteBudget(limits.maxInputBytes, hostBudget && {
            maxBytes: hostBudget.maxBytes,
            check(totalBytes) {
              try { hostBudget.check(totalBytes); } catch (reason) { hostFailure = { reason }; throw reason; }
            }
          });
          const files = new Map<string, Uint8Array>();
          let readFailure: { reason: unknown } | undefined;
          const filePath = (path: string): string => {
            if (path.startsWith("file:")) {
              const url = new URL(path);
              if (url.hostname && url.hostname !== "localhost") throw new Error("file URLs must refer to the local SafeFS filesystem");
              if (url.search || url.hash) throw new Error("file URLs must not contain queries or fragments");
              return decodeURIComponent(url.pathname);
            }
            const colon = path.indexOf(":"), slash = path.indexOf("/");
            if (path.startsWith("//") || (colon >= 0 && (slash < 0 || colon < slash))) throw new Error("external URLs are not supported; use a SafeFS file path");
            return pathOf(context, path);
          };
          const readFile = async (path: string): Promise<Uint8Array> => {
            try {
              check();
              const filename = filePath(path), cached = files.get(filename);
              if (cached) return cached;
              if (files.size >= limits.maxFiles) throw new RangeError("input file limit exceeded");
              const bytes = await collectBytes(inputBudget.read(readFuseFileStream(context.fs, filename, { signal: context.signal, maxBytes: limits.maxInputBytes }), context.signal), { signal: context.signal, maxBytes: limits.maxInputBytes });
              files.set(filename, bytes); check(); return bytes;
            } catch (reason) { readFailure = { reason }; throw reason; }
          };
          const json = (bytes: Uint8Array, label: string): Record<string, unknown> => {
            let value: unknown;
            try { value = JSON.parse(decoder.decode(bytes)); }
            catch (error) { throw new Error(`${label}: invalid JSON (${error instanceof Error ? error.message : String(error)})`); }
            if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${label}: expected a JSON object`);
            return value as Record<string, unknown>;
          };
          const bytes = args.input === "-"
            ? await collectBytes(inputBudget.read(context.stdin, context.signal), { signal: context.signal, maxBytes: limits.maxInputBytes })
            : await readFile(args.input);
          const spec = json(bytes, "Vega specification");
          const config = args.config === undefined ? undefined : json(await readFile(args.config), "--config");
          const number = args.numberLocale === undefined ? undefined : json(await readFile(args.numberLocale), "--format");
          const time = args.timeLocale === undefined ? undefined : json(await readFile(args.timeLocale), "--timeFormat");
          const base = args.baseURL === undefined ? args.input === "-" ? context.cwd : dirname(filePath(args.input)) : filePath(args.baseURL);
          const header = args.header ? encoder.encode(svgHeader) : undefined;
          if (header && header.length > limits.maxOutputBytes) throw new RangeError("output byte limit exceeded");
          output = await renderVega(spec, {
            format: args.format, baseURL: base.endsWith("/") ? base : `${base}/`, readFile, signal: context.signal, checkBudget: check,
            limits: { maxInputBytes: limits.maxInputBytes, maxOutputBytes: limits.maxOutputBytes - (header?.length ?? 0), maxPixels: limits.maxPixels, maxOperations: limits.maxOperations, maxItems: limits.maxItems },
            ...(config === undefined ? {} : { config }),
            ...(number === undefined && time === undefined ? {} : { locale: { ...(number === undefined ? {} : { number }), ...(time === undefined ? {} : { time }) } }),
            ...(args.scale === undefined ? {} : { scale: args.scale }),
            ...(args.ppi === undefined ? {} : { ppi: args.ppi }),
            ...(args.seed === undefined ? {} : { seed: args.seed }),
            ...(args.loglevel === undefined ? {} : { loglevel: args.loglevel }),
            ...(args.style === undefined ? {} : { style: args.style }),
            ...(args.test ? { test: true } : {}),
            onDiagnostic(message) {
              check();
              const bytes = encoder.encode(message.endsWith("\n") ? message : `${message}\n`);
              if (bytes.length > limits.maxOutputBytes - diagnosticBytes) throw new RangeError("diagnostic byte limit exceeded");
              diagnosticBytes += bytes.length; diagnostics.push(bytes);
            }
          });
          check();
          if (readFailure) throw readFailure.reason;
          if (header) {
            if (output.length > limits.maxOutputBytes - header.length - diagnosticBytes) throw new RangeError("output byte limit exceeded");
            const complete = new Uint8Array(header.length + output.length);
            complete.set(header); complete.set(output, header.length); output = complete;
          }
        }
        check();
        if (output.length > limits.maxOutputBytes - diagnosticBytes) throw new RangeError("output byte limit exceeded");
      } catch (error) {
        context.signal.throwIfAborted();
        if (hostFailure) throw hostFailure.reason;
        for (const bytes of diagnostics) await writeBytes(context.stderr, bytes, context.signal);
        await writeBytes(context.stderr, encoder.encode(`${name}: ${error instanceof Error ? error.message : String(error)}\n`), context.signal);
        return { exitCode: 1 };
      }
      for (const bytes of diagnostics) await writeBytes(context.stderr, bytes, context.signal);
      check();
      if (outputPath === "-") await writeBytes(context.stdout, output, context.signal);
      else await writeFileOutput(context, output, bytes => writeFuseFile(context.fs, pathOf(context, outputPath), bytes, { signal: context.signal }));
      return { exitCode: 0 };
    }
  };
}

export function createVegaCommand(options: VegaCommandsOptions = {}): CommandDefinition {
  return command("vega", options);
}

export function createVegaCommands(options: VegaCommandsOptions = {}): readonly CommandDefinition[] {
  return (["vega", "vg2svg", "vg2png", "vg2pdf"] as const).map(name => command(name, options));
}

export function vegaCommands(options: VegaCommandsOptions = {}): VirtualShellPlugin {
  const commands = createVegaCommands(options);
  return { name: "vega-commands", setup(host) { for (const command of commands) host.commands.register(command, { replace: options.replace ?? false }); } };
}
