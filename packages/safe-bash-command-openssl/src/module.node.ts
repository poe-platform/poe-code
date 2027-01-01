import {readFileSync} from "node:fs";

let module: WebAssembly.Module | undefined;
export function loadWasm(): WebAssembly.Module {
  return module ??= new WebAssembly.Module(readFileSync(new URL("../dist/signatures.wasm", import.meta.url)));
}
