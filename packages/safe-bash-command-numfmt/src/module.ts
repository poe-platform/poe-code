import {wasmBase64} from "../dist/wasm.js";

let module: WebAssembly.Module | undefined;
export function loadWasm(): WebAssembly.Module {
  if (module) return module;
  const bytes = Uint8Array as typeof Uint8Array & {fromBase64?: (value: string) => Uint8Array<ArrayBuffer>};
  let decoded: Uint8Array<ArrayBuffer>;
  if (bytes.fromBase64) decoded = bytes.fromBase64(wasmBase64);
  else {
    const binary = atob(wasmBase64);
    decoded = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index++) decoded[index] = binary.charCodeAt(index);
  }
  return module = new WebAssembly.Module(decoded);
}
