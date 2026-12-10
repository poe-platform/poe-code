declare module '#node-wasm' {
  const module: WebAssembly.Module;
  export default module;
}
declare module '#node-platform' {
  const source: string;
  export default source;
}
declare module '#node-engine' {
  const loader: Awaited<ReturnType<import('quickjs-emscripten-core').QuickJSAsyncVariant['importModuleLoader']>>;
  export default loader;
}
