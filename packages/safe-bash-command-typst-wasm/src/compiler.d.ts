declare module 'typst-compiler-runtime' {
  export const TypstCompilerBuilder: any;
  export function createImports(): WebAssembly.Imports;
  export function initialize(instance: WebAssembly.Instance, module: WebAssembly.Module): unknown;
}
