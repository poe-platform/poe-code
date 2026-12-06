declare module "*.wasm" {
  const module: WebAssembly.Module;
  export default module;
}

declare module "#gpg-wasm" {
  export function loadWasm(): WebAssembly.Module;
}
