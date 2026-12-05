import {RustByteDecoder, CodecFormat, CodecStatus} from "safe-bash-byte-codec-engine";
import { PublicDiagnostic } from "safe-bash-contracts/diagnostics";
import type { CommandContext, CommandDefinition } from "safe-bash-contracts";
import { define, options, output, requireOperands, UsageError } from "safe-bash-io-engine/internal";
import { sources, validatedOption } from "./shared.js";

import { z85 } from "./z85.js";

interface Alphabet {
  readonly symbolBytes: Uint8Array;
  readonly bits: number;
  readonly quantum: number;
  readonly format: CodecFormat;
}

function makeAlphabet(symbols: string, bits: number, quantum: number, format: CodecFormat): Alphabet {
  const symbolBytes = new Uint8Array(symbols.length);
  for (let i = 0; i < symbols.length; i++) symbolBytes[i] = symbols.charCodeAt(i);
  return { symbolBytes, bits, quantum, format };
}

const alphabets: Record<string, Alphabet> = {
  base64: makeAlphabet("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/", 6, 4, CodecFormat.Base64),
  base64url: makeAlphabet("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_", 6, 4, CodecFormat.Base64Url),
  base16: makeAlphabet("0123456789ABCDEF", 4, 2, CodecFormat.Base16),
  base32hex: makeAlphabet("0123456789ABCDEFGHIJKLMNOPQRSTUV", 5, 8, CodecFormat.Base32Hex),
  base2msbf: makeAlphabet("01", 1, 8, CodecFormat.Base2Msbf),
  base2lsbf: makeAlphabet("01", 1, 8, CodecFormat.Base2Lsbf),
  base32: makeAlphabet("ABCDEFGHIJKLMNOPQRSTUVWXYZ234567", 5, 8, CodecFormat.Base32),
};

function reverseByte(byte: number): number {
  byte = ((byte & 0x55) << 1) | ((byte >>> 1) & 0x55);
  byte = ((byte & 0x33) << 2) | ((byte >>> 2) & 0x33);
  return ((byte & 0x0f) << 4) | (byte >>> 4);
}

async function encode(context: CommandContext, files: readonly string[], alphabet: Alphabet, wrap: number, maxInputBytes: number): Promise<void> {
  let carry = 0;
  let bits = 0;
  let symbols = 0;
  let column = 0;
  const symbolBytes = alphabet.symbolBytes;
  const aBits = alphabet.bits;
  const aQuantum = alphabet.quantum;
  const mask = (1 << aBits) - 1;
  const outBuf = new Uint8Array(16384);
  let outUsed = 0;
  const emitByte = (byte: number): void => {
    outBuf[outUsed++] = byte;
    symbols = (symbols + 1) % aQuantum;
    if (wrap && ++column === wrap) {
      outBuf[outUsed++] = 10;
      column = 0;
    }
  };
  for await (const chunk of sources(context, files, maxInputBytes)) {
    for (let i = 0; i < chunk.length; i++) {
      carry = (carry << 8) | (alphabet === alphabets.base2lsbf ? reverseByte(chunk[i]!) : chunk[i]!);
      bits += 8;
      while (bits >= aBits) {
        bits -= aBits;
        emitByte(symbolBytes[(carry >> bits) & mask]!);
      }
      carry &= (1 << bits) - 1;
      if (outUsed >= 16000) {
        await output(context, outBuf.slice(0, outUsed));
        outUsed = 0;
      }
    }
    if (outUsed > 0) {
      await output(context, outBuf.slice(0, outUsed));
      outUsed = 0;
    }
  }
  if (bits) emitByte(symbolBytes[carry << (aBits - bits)]!);
  while (symbols) emitByte(61);
  if (wrap && column) outBuf[outUsed++] = 10;
  if (outUsed > 0) await output(context, outBuf.slice(0, outUsed));
}

async function decode(context: CommandContext, files: readonly string[], alphabet: Alphabet, ignore: boolean, maxInputBytes: number): Promise<void> {
  const decoder = new RustByteDecoder(alphabet.format, ignore), buffer = new Uint8Array(8192);
  try {
    for await (const chunk of sources(context, files, maxInputBytes)) {
      let at = 0;
      for (;;) {
        const step = decoder.push(chunk.subarray(at), buffer);
        at += step.read;
        if (step.written) await output(context, buffer.slice(0, step.written));
        if (step.status === CodecStatus.Invalid) throw new PublicDiagnostic("invalid input");
        if (step.status === CodecStatus.Input) break;
      }
    }
    for (;;) {
      const step = decoder.push(new Uint8Array(), buffer, true);
      if (step.written) await output(context, buffer.slice(0, step.written));
      if (step.status === CodecStatus.Invalid) throw new PublicDiagnostic("invalid input");
      if (step.status === CodecStatus.End) break;
    }
  } finally {decoder.close();}
}

function wrapWidth(text: string): number {
  let start = 0;
  while (start < text.length && " \t\n\r\v\f".includes(text[start]!)) start++;
  const negative = text[start] === "-";
  if (negative || text[start] === "+") start++;
  if (start === text.length) throw new UsageError(`invalid number '${text}'`);
  for (let index = start; index < text.length; index++) {
    if (text[index]! < "0" || text[index]! > "9" || (negative && text[index] !== "0")) {
      throw new UsageError(`invalid number '${text}'`);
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
    let encoding = name === "basenc" ? "" : name;
    const encodings = Object.fromEntries([...Object.keys(alphabets), "z85"].map(key => [key, false as const]));
    const parsed = options(context.args, "diw:", { decode: "d", "ignore-garbage": "i", wrap: "w", ...(name === "basenc" ? encodings : {}) }, false, undefined, undefined, key => {
      if (Object.hasOwn(encodings, key)) encoding = key;
    });
    if (!encoding) throw new PublicDiagnostic("missing encoding type");
    requireOperands(parsed.operands, 0, 1);
    const wrap = validatedOption(parsed, "w", wrapWidth, 76);
    if (encoding === "z85") await z85(context, parsed.operands, parsed.flags.has("d"), parsed.flags.has("i"), wrap, maxInputBytes);
    else if (parsed.flags.has("d")) await decode(context, parsed.operands, alphabets[encoding]!, parsed.flags.has("i"), maxInputBytes);
    else await encode(context, parsed.operands, alphabets[encoding]!, wrap, maxInputBytes);
    return { exitCode: 0 };
  }, 1, name === "basenc" ? 1 : 2);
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
  const alphabet = alphabets.base32!;
  if (!isDecode) {
    let carry = 0, bits = 0, symbols = 0, column = 0;
    const symbolBytes = alphabet.symbolBytes;
    const aBits = alphabet.bits;
    const aQuantum = alphabet.quantum;
    const mask = (1 << aBits) - 1;
    const out: number[] = [];
    const emitByte = (byte: number): void => {
      out.push(byte);
      symbols = (symbols + 1) % aQuantum;
      if (wrap && ++column === wrap) {
        out.push(10);
        column = 0;
      }
    };
    for (let i = 0; i < sourceBytes.byteLength; i++) {
      carry = (carry << 8) | sourceBytes[i]!;
      bits += 8;
      while (bits >= aBits) {
        bits -= aBits;
        emitByte(symbolBytes[(carry >> bits) & mask]!);
      }
      carry &= (1 << bits) - 1;
    }
    if (bits) emitByte(symbolBytes[carry << (aBits - bits)]!);
    while (symbols) emitByte(61);
    if (wrap && column) out.push(10);
    return Uint8Array.from(out);
  } else {
    const decoder = new RustByteDecoder(CodecFormat.Base32, ignoreGarbage);
    try {
      const output = new Uint8Array(sourceBytes.length), step = decoder.push(sourceBytes, output, true);
      if (step.status !== CodecStatus.End) return undefined;
      const sliced = output.subarray(0, step.written);
      for (const byte of sliced) if (byte === 0 || byte >= 128) return undefined;
      return sliced;
    } finally {decoder.close();}
  }
}

import { syncCommandEvaluators } from "safe-bash-contracts/runtime-control";
syncCommandEvaluators.evalSyncBase32 = evalSyncBase32;
