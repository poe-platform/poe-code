export async function loadWasm() {
  const [{wasmBrotliBase64}, {decompress}] = await Promise.all([import("./wasm.js"), import("brotli/decompress")]);
  const text = atob(wasmBrotliBase64), bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
  return decompress(bytes);
}
