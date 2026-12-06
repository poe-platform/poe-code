import {byteCodecRuntime} from "./runtime.js";

export function quoteBytes(input: Uint8Array, shell: boolean | "filename", unicode = false): Uint8Array {
  const wasm = byteCodecRuntime();
  const buffer = wasm.codec_quote_create(input.length);
  try {
    new Uint8Array(wasm.memory.buffer, wasm.codec_quote_data(buffer), input.length).set(input);
    wasm.codec_quote(buffer, shell === "filename" ? 2 : Number(shell), unicode);
    return new Uint8Array(wasm.memory.buffer, wasm.codec_quote_data(buffer), wasm.codec_quote_length(buffer)).slice();
  } finally { wasm.codec_quote_destroy(buffer); }
}
