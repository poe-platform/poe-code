import {loadWasm} from "#byte-codec-wasm";

export interface Exports {
  memory: WebAssembly.Memory;
  codec_qoi_create(alpha: boolean): number;
  codec_qoi_push(pointer: number, length: number, final: boolean): number;
  codec_qoi_output(pointer: number): number;
  codec_qoi_destroy(pointer: number): void;
  codec_png_pixels(length: number, depth: number, color: number, count: number, paletteLength: number, transparencyLength: number, wide: boolean): number;
  codec_png_score(length: number, stride: number, reset: boolean): number;
  codec_png_filter(length: number, stride: number, filter: number): void;
  codec_png_create(stride: number, filter: number): number;
  codec_png_push(pointer: number, length: number, previousLength: number): void;
  codec_png_destroy(pointer: number): void;
  codec_quote_create(length: number): number;
  codec_quote_data(buffer: number): number;
  codec_quote_length(buffer: number): number;
  codec_quote(buffer: number, style: number, unicode: boolean): void;
  codec_quote_destroy(buffer: number): void;
  codec_case_point(point: number, uppercase: boolean, unicode: boolean): number;
  codec_case(length: number, uppercase: boolean, unicode: boolean, firstOnly: boolean): number;
  codec_case_written(): number;
  codec_escape(length: number, flags: number): number;
  codec_escape_data(result: number): number;
  codec_escape_length(result: number): number;
  codec_escape_warnings(result: number): number;
  codec_escape_warning_length(result: number): number;
  codec_escape_read(result: number): number;
  codec_escape_stop(result: number): number;
  codec_escape_destroy(result: number): void;
  ssh_key_create(length: number): number;
  ssh_key_data(buffer: number): number;
  ssh_key_length(buffer: number): number;
  ssh_key_transform(buffer: number, operation: number, parameter: number, length: number): number;
  ssh_key_destroy(buffer: number): void;
  pem_decode(buffer: number): number;
  packbits_encode(length: number, final: boolean, repeatPairs: boolean): number;
  packbits_written(): number;
  lzw_input(): number;
  lzw_create(): number;
  lzw_push(pointer: number, length: number, final: boolean): number;
  lzw_output(pointer: number): number;
  lzw_destroy(pointer: number): void;
  codec_decode_create(format: number, parameter: number | boolean, encode: boolean): number;
  codec_decode_push(pointer: number, length: number, capacity: number, final: boolean): number;
  codec_decode_output(): number;
  codec_decode_read(pointer: number): number;
  codec_decode_written(pointer: number): number;
  codec_decode_destroy(pointer: number): void;
  codec_inflate_create(bits: number): number;
  codec_inflate_push(pointer: number, length: number, capacity: number): number;
  codec_inflate_read(pointer: number): number;
  codec_inflate_written(pointer: number): number;
  codec_inflate_message(pointer: number): number;
  codec_inflate_message_length(pointer: number): number;
  codec_inflate_reset(pointer: number): void;
  codec_inflate_destroy(pointer: number): void;
  codec_deflate_create(level: number, bits: number): number;
  codec_deflate_push(pointer: number, length: number, capacity: number, final: boolean): number;
  codec_deflate_read(pointer: number): number;
  codec_deflate_written(pointer: number): number;
  codec_deflate_destroy(pointer: number): void;
}
let wasm: Exports | undefined;

export function byteCodecRuntime(): Exports {
  return wasm ??= new WebAssembly.Instance(loadWasm()).exports as unknown as Exports;
}
