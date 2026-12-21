declare module '*.wasm' {
  const module: WebAssembly.Module;
  export default module;
}

declare module '#ffmpeg-morphology-wasm' {
  export function loadWasm(): WebAssembly.Module;
}

declare module '#ffmpeg-rubberband-wasm' {
  export function loadWasm(): WebAssembly.Module;
}
