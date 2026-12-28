import { unzipSync } from "fflate";

export function decodeFont(font) {
  const text = atob(font.zip);
  const compressed = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) compressed[i] = text.charCodeAt(i);
  const files = unzipSync(compressed, { filter(entry) {
    if (entry.name !== "font.ttf" || entry.originalSize !== font.size) {
      throw new Error("Invalid bundled font length");
    }
    return true;
  } });
  const bytes = files["font.ttf"];
  if (bytes?.length !== font.size) throw new Error("Invalid bundled font length");
  return bytes;
}
