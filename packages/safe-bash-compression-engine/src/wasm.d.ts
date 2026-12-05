declare module "*.wasm" {
  const module: WebAssembly.Module;
  export default module;
}

declare module "#compression-wasm" {
  export function loadWasm(): WebAssembly.Module;
}
