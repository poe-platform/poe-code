import {wasmBase64} from "../dist/wasm.js";

let module: WebAssembly.Module | undefined;
export function loadWasm(): WebAssembly.Module {
  return module ??= new WebAssembly.Module(Uint8Array.from(atob(wasmBase64), char => char.charCodeAt(0)));
}
