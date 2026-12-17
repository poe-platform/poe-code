declare module "*.wasm" {
  const module: WebAssembly.Module;
  export default module;
}

declare module "#ssh-wasm" {
  export function loadWasm(): WebAssembly.Module;
}
