import asset from "./document_converter_rust.wasm" with {type: "file"};

export async function loadWasm() {
  return globalThis.Bun.file(asset).bytes();
}
