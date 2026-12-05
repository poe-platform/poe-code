declare module "*.wasm" {
  const module: WebAssembly.Module;
  export default module;
}

declare module "#checksum-wasm" {
  export function loadWasm(): WebAssembly.Module;
}
