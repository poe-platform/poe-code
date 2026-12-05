import module from "../dist/codec.wasm";

export function loadWasm(): WebAssembly.Module { return module; }
