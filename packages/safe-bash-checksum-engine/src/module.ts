import {wasmBase64} from "../dist/wasm.js";

let module: WebAssembly.Module | undefined;
export function loadWasm(): WebAssembly.Module {
  if (!module) {
    const text = atob(wasmBase64);
    const bytes = new Uint8Array(text.length);
    for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
    module = new globalThis.WebAssembly.Module(bytes);
  }
  return module;
}
