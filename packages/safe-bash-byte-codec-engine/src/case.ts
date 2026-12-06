import { byteCodecRuntime } from "./runtime.js";

export function convertCaseCharacter(character: string, uppercase: boolean, unicode: boolean): string {
  return String.fromCodePoint(byteCodecRuntime().codec_case_point(character.codePointAt(0)!, uppercase, unicode));
}

export function convertCaseChunk(input: Uint8Array, uppercase: boolean, unicode: boolean, firstOnly = false): {bytes: Uint8Array; read: number} {
  const wasm = byteCodecRuntime();
  const piece = input.subarray(0, 1028);
  new Uint8Array(wasm.memory.buffer, wasm.lzw_input(), piece.length).set(piece);
  const read = wasm.codec_case(piece.length, uppercase, unicode, firstOnly);
  return {read, bytes: new Uint8Array(wasm.memory.buffer, wasm.codec_decode_output(), wasm.codec_case_written()).slice()};
}
