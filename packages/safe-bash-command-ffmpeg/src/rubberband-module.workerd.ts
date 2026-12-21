import module from "../dist/rubberband.wasm";

export function loadWasm(): WebAssembly.Module { return module; }
