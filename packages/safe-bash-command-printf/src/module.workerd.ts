import module from "../dist/float.wasm";

export function loadWasm(): WebAssembly.Module { return module; }
