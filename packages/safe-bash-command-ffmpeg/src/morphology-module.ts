import {wasmBase64} from '../dist/morphology-data.js';

let module: WebAssembly.Module | undefined;
export function loadWasm(): WebAssembly.Module {
  if (!module) {
    const text = atob(wasmBase64);
    module = new WebAssembly.Module(Uint8Array.from(text, char => char.charCodeAt(0)));
  }
  return module;
}
