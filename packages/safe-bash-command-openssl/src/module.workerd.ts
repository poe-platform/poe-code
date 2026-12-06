import module from "../dist/signatures.wasm";

export function loadWasm(): WebAssembly.Module { return module; }
