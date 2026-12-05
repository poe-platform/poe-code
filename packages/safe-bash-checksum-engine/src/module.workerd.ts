import module from "../dist/checksum.wasm";

export function loadWasm(): WebAssembly.Module { return module; }
