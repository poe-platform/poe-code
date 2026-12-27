import {statFusePath,readFuseFileStream,writeFuseFile} from "@poe-code/safe-fs/runtime-core";
import {
  collectBytes,
  withInputByteBudget,
  getCommandArguments,
  resolvePath,
  writeBytes,
  writeFileOutput,
  type CommandContext,
  type CommandDefinition,
  type VirtualShellPlugin
} from "safe-bash-contracts";
import { isFsError } from "safe-bash-contracts/errors";
import { yieldTurn } from "safe-bash-contracts/yield";
import {
  QrEncodingError,
  encodeQrSteps,
  kanjiValue,
  type EncodeOptions,
  type QrLevel,
  type QrSymbol
} from "./encoder.js";
import { outputTypes, renderQr, type RenderOptions } from "./render.js";
import { longHelp, shortHelp, versionHelp } from "./help.js";

export interface QrencodeLimits {
  readonly maxInputBytes: number;
  readonly maxOutputBytes: number;
  readonly maxMemoryBytes: number;
}
export interface QrencodeCommandsOptions {
  readonly limits?: Partial<QrencodeLimits>;
  readonly replace?: boolean;
}
export type QrencodeCommandOptions = QrencodeCommandsOptions;
export {
  encodeQr,
  reedSolomon,
  type EncodeOptions,
  type QrLevel,
  type QrSymbol
} from "./encoder.js";

// qrencode uses Linux atoi: strtol saturates before narrowing to a signed int.
function integer(value: string): number {
  const [, sign, digits] = /^[ \t\r\n\v\f]*([+-]?)0*([1-9][0-9]*)?/.exec(value)!;
  const magnitude = BigInt(digits?.slice(0, 20) || "0");
  const limit = sign === "-" ? 1n << 63n : (1n << 63n) - 1n;
  const absolute = magnitude > limit ? limit : magnitude;
  return Number(BigInt.asIntN(32, sign === "-" ? -absolute : absolute));
}
function color(value: string): number[] {
  if (
    (value.length !== 6 && value.length !== 8) ||
    [...value.toLowerCase()].some((c) => !"0123456789abcdef".includes(c))
  )
    throw new Error("Colors must be RRGGBB or RRGGBBAA");
  return [0, 2, 4, 6].map((i) => (i >= value.length ? 255 : parseInt(value.slice(i, i + 2), 16)));
}
function parse(args: readonly string[]) {
  let output: string | undefined, input: string | undefined, operand: number | undefined;
  let type: RenderOptions["type"] = "PNG",
    size = 3,
    margin: number | undefined,
    dpi = 72,
    inline = false,
    rle = false,
    svgPath = false;
  let level: QrLevel = "L",
    version = 0,
    byte = false,
    kanji = false,
    ignorecase = false,
    structured = false,
    micro = false,
    strict = false,
    verbose = false;
  let foreground = [0, 0, 0, 255],
    background = [255, 255, 255, 255],
    end = false;
  let assistance: string | undefined;
  let shortOffset = 1;
  const aliases: Record<string, string> = {
    help: "h",
    output: "o",
    "read-from": "r",
    level: "l",
    size: "s",
    symversion: "v",
    margin: "m",
    dpi: "d",
    type: "t",
    structured: "S",
    kanji: "k",
    casesensitive: "c",
    ignorecase: "i",
    "8bit": "8",
    micro: "M",
    rle: "rle",
    "svg-path": "svg-path",
    inline: "inline",
    "strict-version": "strict-version",
    foreground: "foreground",
    background: "background",
    version: "V",
    verbose: "verbose"
  };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (!end && arg === "--") {
      end = true;
      continue;
    }
    if (end || !arg.startsWith("-") || arg === "-") {
      operand ??= i;
      continue;
    }
    const long = arg.startsWith("--"),
      eq = long ? arg.indexOf("=") : -1;
    let name = long ? arg.slice(2, eq < 0 ? undefined : eq) : arg[shortOffset]!;
    if (long && !Object.hasOwn(aliases, name)) {
      const matches = Object.keys(aliases).filter(option => option.startsWith(name));
      if (matches.length !== 1) return { optionError: matches.length
        ? `option '${arg}' is ambiguous; possibilities: ${matches.map(option => `'--${option}'`).join(" ")}`
        : `unrecognized option '${arg}'` };
      name = matches[0]!;
    }
    const key = long ? aliases[name]! : name;
    let attached = long
      ? eq < 0
        ? undefined
        : arg.slice(eq + 1)
      : arg.length > shortOffset + 1
        ? arg.slice(shortOffset + 1)
        : undefined;
    if (!["o", "r", "t", "s", "m", "d", "l", "v", "foreground", "background"].includes(key)) {
      if (long && attached !== undefined) return { optionError: `option '--${name}' doesn't allow an argument` };
      if (key === "h" || key === "V") {
        assistance = key === "h" ? (long ? longHelp : shortHelp) : versionHelp;
        break;
      } else if (key === "8") byte = true;
      else if (key === "k") kanji = true;
      else if (key === "i") ignorecase = true;
      else if (key === "c") ignorecase = false;
      else if (key === "S") structured = true;
      else if (key === "M") micro = true;
      else if (key === "strict-version") strict = true;
      else if (key === "inline") inline = true;
      else if (key === "rle") rle = true;
      else if (key === "svg-path") svgPath = true;
      else if (key === "verbose") verbose = true;
      else return { invalidShortOption: { index: i, offset: shortOffset } };
      if (!long && ++shortOffset < arg.length) i--;
      else shortOffset = 1;
      continue;
    }
    shortOffset = 1;
    const valueOffset = attached === undefined ? 0 : arg.length - attached.length;
    attached ??= args[++i];
    if (attached === undefined) return { optionError: long
      ? `option '--${name}' requires an argument`
      : `option requires an argument -- '${key}'` };
    if (key === "o") output = attached;
    else if (key === "r") input = attached;
    else if (key === "t") {
      const selected = outputTypes.find(format => format.toLowerCase() === attached.toLowerCase());
      if (!selected) return { invalidValue: { label: "image type", index: i, offset: valueOffset } };
      type = selected;
    } else if (key === "s" || key === "m" || key === "d" || key === "v") {
      const number = integer(attached);
      if (number < (key === "s" ? 1 : 0)) {
        const label = { s: "size", m: "margin", d: "DPI", v: "version" }[key];
        return { diagnostic: `Invalid ${label}: ${number}` };
      }
      if (key === "s") size = number;
      else if (key === "m") margin = number;
      else if (key === "d") dpi = number;
      else version = number;
    } else if (key === "l") {
      const selected = attached[0]?.toUpperCase();
      if (selected !== "L" && selected !== "M" && selected !== "Q" && selected !== "H")
        return { invalidValue: { label: "level", index: i, offset: valueOffset } };
      level = selected;
    } else if (key === "foreground") foreground = color(attached);
    else background = color(attached);
  }
  return {
    output,
    input,
    operand,
    ignorecase,
    structured,
    assistance,
    verbose,
    encode: { version, level, byte, kanji, micro, strict },
    render: { type, size, margin: margin ?? (micro ? 2 : 4), dpi, foreground, background, inline, rle, svgPath }
  };
}

async function* symbols(
  data: Uint8Array,
  options: EncodeOptions,
  structured: boolean,
  signal: AbortSignal,
  checkBudget: () => void
): AsyncGenerator<QrSymbol> {
  const encode = async (input: Uint8Array, encoding: EncodeOptions): Promise<QrSymbol> => {
    const steps = encodeQrSteps(input, encoding);
    for (;;) {
      checkBudget();
      const next = steps.next();
      if (next.done) return next.value;
      await yieldTurn(signal);
    }
  };
  checkBudget();
  await yieldTurn(signal);
  if (!structured) {
    yield await encode(data, options);
    return;
  }
  try {
    yield await encode(data, { ...options, strict: true });
    return;
  } catch (error) {
    checkBudget();
    if (!(error instanceof QrEncodingError))
      throw error; /* Split a payload that does not fit one symbol. */
  }
  let parity = 0;
  for (const value of data) parity ^= value;
  const parts: Uint8Array[] = [];
  for (let offset = 0; offset < data.length; ) {
    await yieldTurn(signal);
    if (parts.length === 16) throw new QrEncodingError("Structured append exceeds 16 symbols");
    let low = 0,
      high = Math.min(data.length - offset, 7089);
    // Capacity is monotone only at complete characters: an unmatched Kanji
    // lead byte can cost more bits than the complete pair that follows it.
    const boundaries = options.kanji && !options.byte ? [0] : undefined;
    if (boundaries) {
      for (let length = 0; length < high; ) {
        length += kanjiValue(data, offset + length) >= 0 ? 2 : 1;
        if (length <= high) boundaries.push(length);
      }
      high = boundaries.length - 1;
    }
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      const length = boundaries?.[middle] ?? middle;
      try {
        await encode(data.subarray(offset, offset + length), {
          ...options,
          strict: true,
          append: [0, 16, parity]
        });
        low = middle;
      } catch (error) {
        checkBudget();
        if (!(error instanceof QrEncodingError)) throw error;
        high = middle - 1;
      }
    }
    if (!low) throw new QrEncodingError("Input does not fit a structured symbol");
    const length = boundaries?.[low] ?? low;
    parts.push(data.subarray(offset, offset + length));
    offset += length;
  }
  for (let index = 0; index < parts.length; index++) {
    await yieldTurn(signal);
    yield await encode(parts[index]!, {
      ...options,
      strict: true,
      append: [index, parts.length, parity]
    });
  }
}

export function createQrencodeCommand(options: QrencodeCommandsOptions = {}): CommandDefinition {
  const limits: QrencodeLimits = {
    maxInputBytes: 113424,
    maxOutputBytes: 16 * 1024 * 1024,
    maxMemoryBytes: 64 * 1024 * 1024,
    ...options.limits
  };
  for (const [name, value] of Object.entries(limits))
    if (!Number.isSafeInteger(value) || value < 1) throw new RangeError(`Invalid ${name}`);
  return {
    name: "qrencode",
    execute: withInputByteBudget(async (context: CommandContext) => {
      context.signal.throwIfAborted();
      const fail = async (message: string) => {
        await writeBytes(context.stderr, new TextEncoder().encode(message + "\n"), context.signal);
        return { exitCode: 1 };
      };
      let releaseEncoding: (() => void) | undefined;
      let admissionFailed = false;
      let executionFailed = false;
      let executionReason: unknown;
      const checkBudget = () => {
        if (executionFailed) throw executionReason;
        try {
          context.signal.throwIfAborted();
          context.checkBudget?.();
        } catch (error) {
          executionFailed = true;
          executionReason = error;
          throw error;
        }
      };
      const reserve = (bytes: number) => {
        try {
          return context.memoryBudget?.reserve(bytes);
        } catch (error) {
          admissionFailed = true;
          throw error;
        }
      };
      try {
        const carrier = getCommandArguments(context),
          parsed = parse(carrier.args);
        if (parsed.optionError !== undefined)
          return fail(`qrencode: ${parsed.optionError}\nTry "qrencode --help" for more information.`);
        if (parsed.diagnostic !== undefined) return fail(parsed.diagnostic);
        if (parsed.invalidValue) {
          const { label, index, offset } = parsed.invalidValue;
          await writeBytes(context.stderr, new TextEncoder().encode(`Invalid ${label}: `), context.signal);
          await writeBytes(context.stderr, carrier.bytes(index)!.subarray(offset), context.signal);
          return fail("");
        }
        if (parsed.invalidShortOption) {
          const { index, offset } = parsed.invalidShortOption;
          await writeBytes(context.stderr, new TextEncoder().encode("qrencode: invalid option -- '"), context.signal);
          await writeBytes(context.stderr, carrier.bytes(index)!.subarray(offset, offset + 1), context.signal);
          return fail("'\nTry \"qrencode --help\" for more information.");
        }
        if (!carrier.args.length) {
          await writeBytes(context.stderr, new TextEncoder().encode(shortHelp), context.signal);
          return { exitCode: 1 };
        }
        if (parsed.assistance) {
          await writeBytes(context.stdout, new TextEncoder().encode(parsed.assistance), context.signal);
          return { exitCode: 0 };
        }
        const type = parsed.render.type;
        if (parsed.output === undefined && type === "PNG")
          return fail("No output filename is given.");
        if (limits.maxMemoryBytes < 2 * 1024 * 1024)
          throw new Error("QR encoding exceeds memory budget");
        const inputLimit = Math.min(
          limits.maxInputBytes,
          Math.floor((limits.maxMemoryBytes - 2 * 1024 * 1024) / 64),
          parsed.structured ? 113424 : 7089
        );
        // Covers collected input, case folding, segment search, and QR matrices.
        // Structured append reuses this workspace for each symbol.
        releaseEncoding = reserve(2 * 1024 * 1024 + inputLimit * 64);
        context.signal.throwIfAborted();
        let data: Uint8Array;
        if (parsed.operand !== undefined) {
          if (carrier.args[parsed.operand]!.length > inputLimit)
            throw new Error("Input exceeds byte limit");
          data = carrier.bytes(parsed.operand)!;
        } else if (parsed.input !== undefined) {
          if (!parsed.input) return fail("Cannot read input file .");
          const path = resolvePath(context.cwd, parsed.input);
          try {
            const stat = await statFusePath(context.fs, path, { signal: context.signal });
            if (stat.type === "directory") return fail("No input data.");
            if (inputLimit !== Infinity && stat.size > BigInt(inputLimit)) throw new Error("Input exceeds byte limit");
            data = await collectBytes(readFuseFileStream(context.fs, path, { signal: context.signal }), {
              maxBytes: inputLimit, maxMemoryBytes: limits.maxMemoryBytes, signal: context.signal
            });
          } catch (error) {
            context.signal.throwIfAborted();
            if (isFsError(error, "ENOENT") || isFsError(error, "ENOTDIR") || isFsError(error, "EACCES"))
              return fail(`Cannot read input file ${parsed.input}.`);
            throw error;
          }
        } else
          data = await collectBytes(context.stdin, {
            maxBytes: inputLimit,
            maxMemoryBytes: limits.maxMemoryBytes,
            signal: context.signal
          });
        if (data.length > inputLimit) throw new Error("Input exceeds byte limit");
        if (data.length * 64 + 2 * 1024 * 1024 > limits.maxMemoryBytes)
          throw new Error("QR encoding exceeds memory budget");
        if (!data.length && parsed.operand === undefined) return fail("No input data.");
        const maxVersion = parsed.encode.micro ? 4 : 40;
        if (parsed.encode.version > maxVersion) return fail(`Version number should be less or equal to ${maxVersion}.`);
        if (parsed.encode.micro && parsed.structured) return fail("Micro QR Code does not support structured symbols.");
        if (parsed.encode.micro && parsed.encode.level === "H") return fail("Failed to encode the input data: Invalid argument");
        if (!parsed.encode.byte) {
          const nul = data.indexOf(0);
          if (nul >= 0) data = data.subarray(0, nul);
        }
        if (!data.length) return fail("Failed to encode the input data: Invalid argument");
        if (parsed.structured) {
          if (!parsed.encode.version) return fail("Version number must be specified to encode structured symbols.");
          if (parsed.output === undefined) return fail("An output filename must be specified to store the structured images.");
          if (type === "PNG32" || type === "ASCIIi" || type === "ANSI256UTF8") return fail("Unknown image type.");
        }
        if (parsed.ignorecase && !parsed.encode.byte) {
          data = data.slice();
          for (let i = 0; i < data.length; i++) {
            if (parsed.encode.kanji && kanjiValue(data, i) >= 0) {
              i++;
              continue;
            }
            if (data[i]! >= 97 && data[i]! <= 122) data[i] = data[i]! - 32;
          }
        }
        let outputBytes = 0;
        let i = 0;
        for await (const code of symbols(data, parsed.encode, parsed.structured, context.signal, checkBudget)) {
          let name = parsed.output;
          if (name !== undefined && parsed.structured) {
            const ext = type === "PNG" || type === "SVG" || type === "EPS" || type === "XPM" ? "." + type.toLowerCase() : ".txt";
            const dot = name.length > ext.length && name.toLowerCase().endsWith(ext) ? name.length - ext.length : name.length;
            name = name.slice(0, dot) + "-" + String(i + 1).padStart(2, "0") + name.slice(dot);
          }
          if (parsed.verbose)
            await writeBytes(context.stderr, new TextEncoder().encode(`File: ${name ?? "(stdout)"}, Version: ${code.version}\n`), context.signal);
          await yieldTurn(context.signal);
          checkBudget();
          let releaseOutput: (() => void) | undefined;
          try {
            const output = await renderQr(
              code,
              parsed.render,
              limits.maxMemoryBytes - data.length * 64 - code.modules.length ** 2 * 16,
              bytes => {
                releaseOutput = reserve(bytes);
                context.signal.throwIfAborted();
              },
              checkBudget
            );
            outputBytes += output.length;
            if (outputBytes > limits.maxOutputBytes) throw new Error("QR output exceeds byte limit");
            checkBudget();
            if (name !== undefined && (parsed.structured || name !== "-")) {
              if (!name) return fail("Failed to create file: \nNo such file or directory");
              await writeFileOutput(context, output, (bytes) =>
                writeFuseFile(context.fs, resolvePath(context.cwd, name), bytes, {
                  signal: context.signal
                })
              );
            } else await writeBytes(context.stdout, output, context.signal);
          } finally {
            releaseOutput?.();
          }
          i++;
        }
        return { exitCode: 0 };
      } catch (error) {
        if (executionFailed) throw executionReason;
        if (admissionFailed) throw error;
        context.signal.throwIfAborted();
        if (
          error instanceof Error &&
          (error.name === "BudgetExceededError" || error.name === "AbortError")
        )
          throw error;
        if (error instanceof QrEncodingError) return fail("Failed to encode the input data: Input data too large");
        return fail(`qrencode: ${error instanceof Error ? error.message : String(error)}`);
      } finally {
        releaseEncoding?.();
      }
    })
  };
}
export function createQrencodeCommands(
  options: QrencodeCommandsOptions = {}
): readonly CommandDefinition[] {
  return [createQrencodeCommand(options)];
}
export function qrencodeCommands(options: QrencodeCommandsOptions = {}): VirtualShellPlugin {
  const command = createQrencodeCommand(options);
  return {
    name: "qrencode-commands",
    setup(host) {
      host.commands.register(command, { replace: options.replace ?? false });
    }
  };
}
