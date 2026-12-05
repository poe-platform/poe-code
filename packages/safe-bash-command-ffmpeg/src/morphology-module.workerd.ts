import module from '../dist/morphology.wasm';

export function loadWasm(): WebAssembly.Module { return module; }
