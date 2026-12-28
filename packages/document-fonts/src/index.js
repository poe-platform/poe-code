import data from "./cjk-data.js";
import { decompress } from "brotli/decompress";

export const cjkFontLength = data.length;

export function decodeCjkFont() {
  const text = atob(data.base64);
  const compressed = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) compressed[i] = text.charCodeAt(i);
  const native = globalThis.process?.getBuiltinModule?.("node:zlib");
  const bytes = native ? native.brotliDecompressSync(compressed) : decompress(compressed);
  if (bytes.length !== cjkFontLength) throw new Error("Invalid bundled CJK font length");
  return bytes;
}
