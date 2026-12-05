import {loadWasm} from "#lzw-wasm";

export interface Exports {
  memory: WebAssembly.Memory;
  lzw_input(): number;
  lzw_create(): number;
  lzw_push(pointer: number, length: number, final: boolean): number;
  lzw_output(pointer: number): number;
  lzw_destroy(pointer: number): void;
  lzw_decode_create(earlyChange: number): number;
  lzw_decode_push(pointer: number, length: number, capacity: number): number;
  lzw_decode_output(): number;
  lzw_decode_read(pointer: number): number;
  lzw_decode_written(pointer: number): number;
  lzw_decode_destroy(pointer: number): void;
}
let wasm: Exports | undefined;

export function lzwRuntime(): Exports {
  return wasm ??= new WebAssembly.Instance(loadWasm()).exports as unknown as Exports;
}
