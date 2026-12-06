import { loadWasm } from "#truncate-wasm";

const modes = ["absolute", "relative", "minimum", "maximum", "down", "up"] as const;
export type SizeMode = typeof modes[number];
interface Exports {
  memory: WebAssembly.Memory;
  truncate_new(): number;
  truncate_destroy(request: number): void;
  truncate_input(request: number, length: number): number;
  truncate_parse(request: number, mode: number): number;
  truncate_value(request: number): bigint;
  truncate_mode(request: number): number;
  truncate_start(request: number): number;
}
let runtime: Exports | undefined;

export function parseSize(input: Uint8Array, mode: SizeMode): { value: bigint; mode: SizeMode; error: number; start: number } {
  const wasm = runtime ??= new WebAssembly.Instance(loadWasm()).exports as unknown as Exports;
  const request = wasm.truncate_new();
  try {
    const pointer = wasm.truncate_input(request, input.length);
    new Uint8Array(wasm.memory.buffer, pointer, input.length).set(input);
    const error = wasm.truncate_parse(request, modes.indexOf(mode));
    return { value: wasm.truncate_value(request), mode: modes[wasm.truncate_mode(request)]!, error, start: wasm.truncate_start(request) };
  } finally { wasm.truncate_destroy(request); }
}
