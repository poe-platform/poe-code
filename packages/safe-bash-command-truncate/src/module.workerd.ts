import module from "../dist/numeric.wasm";

export function loadWasm(): WebAssembly.Module { return module; }
