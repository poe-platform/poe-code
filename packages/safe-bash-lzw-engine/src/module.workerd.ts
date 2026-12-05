import module from "../dist/lzw.wasm";

export function loadWasm(): WebAssembly.Module { return module; }
