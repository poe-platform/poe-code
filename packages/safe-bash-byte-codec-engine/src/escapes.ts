import {byteCodecRuntime} from "./runtime.js";

const encoder = new TextEncoder();

export function decodeEscapeChunk(input: Uint8Array, options: {
  zeroOctal?: boolean; bareOctal?: boolean; unicode?: boolean; literal?: boolean; externalEcho?: boolean; shell?: "quote" | "parameter";
}): {bytes: Uint8Array; warnings: Uint8Array; read: number; stop: boolean} {
  const piece = input.subarray(0, 1034);
  const flags = Number(options.zeroOctal ?? false) | Number(options.bareOctal ?? false) << 1
    | Number(options.unicode !== undefined) << 2 | Number(options.unicode ?? false) << 3
    | Number(options.literal ?? false) << 4 | (options.shell === "quote" ? 32 : options.shell === "parameter" ? 64 : 0)
    | Number(options.externalEcho ?? false) << 7;
  const wasm = byteCodecRuntime();
  new Uint8Array(wasm.memory.buffer, wasm.lzw_input(), piece.length).set(piece);
  const result = wasm.codec_escape(piece.length, flags);
  try {
    return {
      bytes: new Uint8Array(wasm.memory.buffer, wasm.codec_escape_data(result), wasm.codec_escape_length(result)).slice(),
      warnings: new Uint8Array(wasm.memory.buffer, wasm.codec_escape_warnings(result), wasm.codec_escape_warning_length(result)).slice(),
      read: wasm.codec_escape_read(result),
      stop: wasm.codec_escape_stop(result) !== 0,
    };
  } finally { wasm.codec_escape_destroy(result); }
}

export function escapeBytes(text: string | Uint8Array, zeroOctal = false, bareOctal = false,
  unicode?: { utf8: boolean; missingDigit: (escape: string) => void }, literalFormat = false, externalEcho = false): { bytes: Uint8Array; stop: boolean } {
  const input = typeof text === "string" ? encoder.encode(text) : text;
  const chunks: Uint8Array[] = [];
  let total = 0, offset = 0, stop = false;
  const options = {zeroOctal, bareOctal, ...(unicode ? {unicode: unicode.utf8} : {}), literal: literalFormat, externalEcho};
  while (offset < input.length && !stop) {
    const result = decodeEscapeChunk(input.subarray(offset), options);
    chunks.push(result.bytes);
    total += result.bytes.length;
    offset += result.read;
    stop = result.stop;
    for (const warning of result.warnings) unicode?.missingDigit(String.fromCharCode(warning));
  }
  const bytes = new Uint8Array(total);
  offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  return {bytes, stop};
}
