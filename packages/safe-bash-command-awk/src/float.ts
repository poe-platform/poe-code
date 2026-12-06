import {loadWasm} from "#awk-wasm";
import {ProgramError} from "safe-bash-io-engine/commands/text-programs/shared";

interface Exports {
  memory: WebAssembly.Memory;
  awk_format(value: number, conversion: number, precision: number, alternate: boolean): number;
  awk_data(value: number): number;
  awk_length(value: number): number;
  awk_destroy(value: number): void;
}

let runtime: Exports | undefined;
let admission: ((length: number) => boolean) | undefined;
const decoder = new TextDecoder();

export function preciseFloat(value: number, precision: number, conversion: string, alternate: boolean, admit: (length: number) => void): string {
  const wasm = runtime ??= new WebAssembly.Instance(loadWasm(), {
    env: {admit: (length: number) => admission?.(length >>> 0) ?? false},
  }).exports as unknown as Exports;
  const previous = admission;
  let failure: {error: unknown} | undefined;
  // Return a failure to Rust so its owned buffers are released before rethrowing.
  admission = length => {
    try { admit(length); return true; }
    catch (error) { failure = {error}; return false; }
  };
  let pointer = 0;
  try {
    pointer = wasm.awk_format(value, conversion.charCodeAt(0), precision, alternate);
    if (!pointer) {
      if (failure) throw failure.error;
      throw new ProgramError("text buffer limit exceeded");
    }
    return decoder.decode(new Uint8Array(wasm.memory.buffer, wasm.awk_data(pointer), wasm.awk_length(pointer)));
  } finally {
    if (pointer) wasm.awk_destroy(pointer);
    admission = previous;
  }
}
