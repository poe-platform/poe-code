declare module "*.wasm" {
  const module: WebAssembly.Module;
  export default module;
}

declare module "#lzw-wasm" {
  export function loadWasm(): WebAssembly.Module;
}
