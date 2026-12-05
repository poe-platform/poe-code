declare module "*.wasm" {
  const module: WebAssembly.Module;
  export default module;
}

declare module "#byte-codec-wasm" {
  export function loadWasm(): WebAssembly.Module;
}
