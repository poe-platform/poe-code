declare module '#node-wasm' {
  const module: WebAssembly.Module;
  export default module;
}
declare module '#node-platform' {
  const source: string;
  export default source;
}
declare module '#node-engine' {
  type Loader = Extract<Awaited<ReturnType<import('quickjs-emscripten-core').QuickJSAsyncVariant['importModuleLoader']>>, (...args: never[]) => unknown>;
  const loader: (options?: Parameters<Loader>[0] & {
    nodeInterrupt?: (resume: (interrupted: number) => void, interrupted: () => number) => void;
  }) => ReturnType<Loader>;
  export default loader;
}
