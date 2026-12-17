import module from "../dist/keys.wasm";

export function loadWasm(): WebAssembly.Module { return module; }
