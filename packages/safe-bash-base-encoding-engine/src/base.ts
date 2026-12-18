import {RustByteCodec, CodecFormat, CodecStatus} from "safe-bash-byte-codec-engine";
import { yieldTurn } from "safe-bash-contracts/yield";
import { PublicDiagnostic } from "safe-bash-contracts/diagnostics";
import type { ByteSource, CommandContext, CommandDefinition } from "safe-bash-contracts";
import { define, options, output, requireOperands, UsageError } from "safe-bash-io-engine/internal";
import { gnuInformationSync } from "safe-bash-io-engine/gnu-information";
import { rows, sources } from "./shared.js";

const formats: Record<string, CodecFormat> = {
  base64: CodecFormat.Base64,
  base64url: CodecFormat.Base64Url,
  base32: CodecFormat.Base32,
  base32hex: CodecFormat.Base32Hex,
  base16: CodecFormat.Base16,
  base2msbf: CodecFormat.Base2Msbf,
  base2lsbf: CodecFormat.Base2Lsbf,
  z85: CodecFormat.Z85,
  base58: CodecFormat.Base58,
};

/** GNU fills a 5600-byte Base64url block after optional garbage filtering. */
async function* base64urlBlocks(source: ByteSource, ignoreGarbage: boolean, context: CommandContext): ByteSource {
  const release = context.memoryBudget?.reserve(5600);
  try {
    const block = new Uint8Array(5600);
    let used = 0;
    for await (const chunk of source) {
      for (const byte of chunk) {
        if (ignoreGarbage && !((byte >= 65 && byte <= 90) || (byte >= 97 && byte <= 122)
          || (byte >= 48 && byte <= 57) || byte === 45 || byte === 95 || byte === 61)) continue;
        block[used++] = byte;
        if (used === block.length) {
          context.signal.throwIfAborted();
          yield block;
          context.signal.throwIfAborted();
          used = 0;
        }
      }
    }
    if (used) {
      context.signal.throwIfAborted();
      yield block.subarray(0, used);
    }
  } finally { release?.(); }
}

async function convert(context: CommandContext, files: readonly string[], format: CodecFormat, decode: boolean, parameter: number | boolean, maxInputBytes: number): Promise<void> {
  const codec = new RustByteCodec(format, parameter, !decode, context.memoryBudget);
  let releaseBuffer: (() => void) | undefined;
  try {
    releaseBuffer = context.memoryBudget?.reserve(16384);
    const buffer = new Uint8Array(16384);
    const write = async (length: number): Promise<void> => {
      const release = context.memoryBudget?.reserve(length);
      try { await output(context, buffer.slice(0, length)); }
      finally { release?.(); }
    };
    let source = sources(context, files, maxInputBytes);
    const base64url = format === CodecFormat.Base64Url && decode;
    if (base64url) source = base64urlBlocks(source, parameter === true, context);
    const z85 = format === CodecFormat.Z85 && !decode;
    // GNU validates each complete 30 KiB Z85 input block before publishing it.
    for await (const chunk of z85 ? rows(source, 30720, context.memoryBudget) : source) {
      // GNU rejects the entire URL block before decoding any of its bytes.
      if (base64url && (chunk.includes(43) || chunk.includes(47))) throw new PublicDiagnostic("invalid input");
      if (z85 && chunk.length % 4) throw new PublicDiagnostic("invalid input (length must be multiple of 4 characters)");
      let at = 0;
      for (;;) {
        context.signal.throwIfAborted();
        const step = codec.push(chunk.subarray(at), buffer);
        at += step.read;
        if (step.written) await write(step.written);
        if (step.status === CodecStatus.Invalid) throw new PublicDiagnostic("invalid input");
        if (step.status === CodecStatus.Input) break;
        if (step.status === CodecStatus.Yield) await yieldTurn(context.signal);
      }
    }
    for (;;) {
      context.signal.throwIfAborted();
      const step = codec.push(new Uint8Array(), buffer, true);
      if (step.written) await write(step.written);
      if (step.status === CodecStatus.Invalid) throw new PublicDiagnostic("invalid input");
      if (step.status === CodecStatus.End) break;
      if (step.status === CodecStatus.Yield) await yieldTurn(context.signal);
    }
  } finally {
    releaseBuffer?.();
    codec.close();
  }
}

function wrapWidth(text: string): number {
  let start = 0;
  while (start < text.length && " \t\n\r\v\f".includes(text[start]!)) start++;
  const negative = text[start] === "-";
  if (negative || text[start] === "+") start++;
  if (start === text.length) throw new PublicDiagnostic(`invalid wrap size: '${text}'`);
  for (let index = start; index < text.length; index++) {
    if (text[index]! < "0" || text[index]! > "9" || (negative && text[index] !== "0")) {
      throw new PublicDiagnostic(`invalid wrap size: '${text}'`);
    }
  }
  while (text[start] === "0") start++;
  const digits = text.slice(start);
  // GNU treats positive intmax_t overflow as disabled wrapping.
  if (digits.length > 19 || (digits.length === 19 && digits > "9223372036854775807")) return 0;
  return Number(digits);
}

export function createBaseCommand(name: "base64" | "base32" | "basenc", maxInputBytes: number): CommandDefinition {
  return define(name, async context => {
    const information = { option: "" };
    try {
      let encoding = name === "basenc" ? "" : name;
      const encodings = Object.fromEntries(Object.keys(formats).map(key => [key, false as const]));
      let wrap = 76;
      const parsed = options(context.args, "diw:", { help: false, version: false, decode: "d", "ignore-garbage": "i", wrap: "w", ...(name === "basenc" ? encodings : {}) }, context.env.POSIXLY_CORRECT !== undefined, undefined, undefined, (key, value) => {
        if (key === "w") wrap = wrapWidth(value!);
        if (key === "help" || key === "version") {
          information.option = `--${key}`;
          throw information;
        }
        if (Object.hasOwn(encodings, key)) encoding = key;
      });
      if (!encoding) throw new UsageError("missing encoding type");
      requireOperands(parsed.operands, 0, 1);
      await convert(context, parsed.operands, formats[encoding]!, parsed.flags.has("d"), parsed.flags.has("d") ? parsed.flags.has("i") : wrap, maxInputBytes);
      return { exitCode: 0 };
    } catch (error) {
      if (error === information) {
        await output(context, gnuInformationSync(name, [information.option])!);
        return { exitCode: 0 };
      }
      if (error instanceof UsageError) throw new PublicDiagnostic(`${error.message}\nTry '${name} --help' for more information.`);
      throw error;
    }
  }, 1, 1);
}

export function evalSyncBase32(
  inBytes: Uint8Array | undefined,
  opArgs: readonly string[],
  readFileSync?: (p: string) => Uint8Array | undefined,
): Uint8Array | undefined {
  let isDecode = false;
  let ignoreGarbage = false;
  let wrap = 76;
  let ended = false;
  const operands: string[] = [];
  for (let i = 0; i < opArgs.length; i++) {
    const a = opArgs[i]!;
    if (!ended && a === "--") { ended = true; continue; }
    if (!ended && (a === "-d" || a === "--decode")) { isDecode = true; continue; }
    if (!ended && (a === "-i" || a === "--ignore-garbage")) { ignoreGarbage = true; continue; }
    if (!ended && (a === "-di" || a === "-id")) { isDecode = true; ignoreGarbage = true; continue; }
    if (!ended && (a === "-w" || a === "--wrap")) {
      if (i + 1 >= opArgs.length || !/^[0-9]+$/.test(opArgs[i + 1]!)) return undefined;
      wrap = Number(opArgs[++i]!);
      continue;
    }
    if (!ended && a.startsWith("-w") && /^[0-9]+$/.test(a.slice(2))) {
      wrap = Number(a.slice(2));
      continue;
    }
    if (!ended && a.startsWith("--wrap=") && /^[0-9]+$/.test(a.slice(7))) {
      wrap = Number(a.slice(7));
      continue;
    }
    if (!ended && a.startsWith("-") && a !== "-") return undefined;
    operands.push(a);
  }
  if (operands.length > 1 || !Number.isSafeInteger(wrap)) return undefined;
  let sourceBytes = inBytes;
  if (operands.length === 1 && operands[0] !== "-") {
    if (!readFileSync) return undefined;
    const fb = readFileSync(operands[0]!);
    if (!fb) return undefined;
    sourceBytes = fb;
  }
  if (!sourceBytes || sourceBytes.byteLength > 16384) return undefined;
  const codec = new RustByteCodec(CodecFormat.Base32, isDecode ? ignoreGarbage : wrap, !isDecode);
  try {
    const output = new Uint8Array(isDecode ? sourceBytes.length : Math.ceil(sourceBytes.length / 5) * 16 + 1);
    const step = codec.push(sourceBytes, output, true);
    if (step.status !== CodecStatus.End) return undefined;
    const sliced = output.subarray(0, step.written);
    if (isDecode) for (const byte of sliced) if (byte === 0 || byte >= 128) return undefined;
    return sliced;
  } finally {codec.close();}
}

import { syncCommandEvaluators } from "safe-bash-contracts/runtime-control";
syncCommandEvaluators.evalSyncBase32 = evalSyncBase32;
