export async function loadWasm() {
  const {wasmGzipBase64} = await import("./wasm.js");
  const text = atob(wasmGzipBase64), bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());
}
