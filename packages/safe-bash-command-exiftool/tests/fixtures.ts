import { pngChunk } from "../src/png.js";

export function fixture(...titles: string[]): Uint8Array {
  // Original one-pixel image chunks: independent fixture bytes, not the writer.
  const base = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII="), character => character.charCodeAt(0));
  const texts = titles.map(title => pngChunk("tEXt", new TextEncoder().encode("Title\0" + title)));
  const chunks = [base.subarray(0,33), ...texts, base.subarray(33)];
  const output = new Uint8Array(chunks.reduce((size, chunk) => size + chunk.length, 0));
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.length;
  }
  return output;
}
