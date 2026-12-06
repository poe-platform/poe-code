declare module "*.wasm" {
  const module: WebAssembly.Module;
  export default module;
}

declare module "#openssl-wasm" {
  export function loadWasm(): WebAssembly.Module;
}
