import module from "../dist/openpgp.wasm";

export function loadWasm(): WebAssembly.Module { return module; }
