import {readFileSync} from "node:fs";

let module: WebAssembly.Module | undefined;
export function loadWasm(): WebAssembly.Module {
  return module ??= new WebAssembly.Module(readFileSync(new URL("../dist/keys.wasm", import.meta.url)));
}
