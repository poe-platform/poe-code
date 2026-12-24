declare module 'typst-compiler-runtime' {
  export const TypstCompilerBuilder: any;
  export function createImports(): WebAssembly.Imports;
  export function initialize(instance: WebAssembly.Instance, module: WebAssembly.Module): unknown;
}
declare module 'typst-renderer-runtime' {
  export const TypstRenderer: any;
  export function createImports(): WebAssembly.Imports;
  export function initialize(instance: WebAssembly.Instance, module: WebAssembly.Module): unknown;
}
declare module 'typst-raster-runtime' {
  export const Rasterizer: any;
  export function createImports(): WebAssembly.Imports;
  export function initialize(instance: WebAssembly.Instance, module: WebAssembly.Module): unknown;
}
