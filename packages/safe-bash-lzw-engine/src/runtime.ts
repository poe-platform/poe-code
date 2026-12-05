import {loadWasm} from "#lzw-wasm";

export interface Exports {
  memory: WebAssembly.Memory;
  lzw_input(): number;
  lzw_create(): number;
  lzw_push(pointer: number, length: number, final: boolean): number;
  lzw_output(pointer: number): number;
  lzw_destroy(pointer: number): void;
}
let wasm: Exports | undefined;

export function lzwRuntime(): Exports {
  return wasm ??= new WebAssembly.Instance(loadWasm()).exports as unknown as Exports;
}
