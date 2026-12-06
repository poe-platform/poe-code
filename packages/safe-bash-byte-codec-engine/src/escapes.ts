import {byteCodecRuntime} from "./runtime.js";

const encoder = new TextEncoder();

export function escapeBytes(text: string | Uint8Array, zeroOctal = false, bareOctal = false,
  unicode?: { utf8: boolean; missingDigit: (escape: string) => void }, literalFormat = false): { bytes: Uint8Array; stop: boolean } {
  const input = typeof text === "string" ? encoder.encode(text) : text;
  const chunks: Uint8Array[] = [];
  let total = 0, offset = 0, stop = false;
  const flags = Number(zeroOctal) | Number(bareOctal) << 1 | Number(unicode !== undefined) << 2
    | Number(unicode?.utf8 ?? false) << 3 | Number(literalFormat) << 4;
  if (input.length) {
    const wasm = byteCodecRuntime();
    while (offset < input.length && !stop) {
      const piece = input.subarray(offset, offset + 1034);
      new Uint8Array(wasm.memory.buffer, wasm.lzw_input(), piece.length).set(piece);
      const result = wasm.codec_escape(piece.length, flags);
      let warnings: Uint8Array;
      try {
        const bytes = new Uint8Array(wasm.memory.buffer, wasm.codec_escape_data(result), wasm.codec_escape_length(result)).slice();
        chunks.push(bytes);
        total += bytes.length;
        warnings = new Uint8Array(wasm.memory.buffer, wasm.codec_escape_warnings(result), wasm.codec_escape_warning_length(result)).slice();
        offset += wasm.codec_escape_read(result);
        stop = wasm.codec_escape_stop(result) !== 0;
      } finally { wasm.codec_escape_destroy(result); }
      for (const warning of warnings) unicode?.missingDigit(String.fromCharCode(warning));
    }
  }
  const bytes = new Uint8Array(total);
  offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  return {bytes, stop};
}
