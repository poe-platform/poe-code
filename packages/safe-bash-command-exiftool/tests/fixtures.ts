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

// Hand-authored marker fixture: Adobe transform=2, removable COM/EXIF, and
// an opaque frame/scan including stuffed FF and a restart marker.
export const adobeApp14 = [255,238,0,14,65,100,111,98,101,0,100,0,0,0,0,2];
export const jpegFrameScan = [255,192,0,11,8,0,32,0,64,1,1,17,0,
  255,218,0,8,1,1,0,0,63,0,7,255,0,8,255,208,9,255,217];
export const jpegRemovableMetadata = [255,254,0,9,99,111,109,109,101,110,116,
  255,225,0,22,69,120,105,102,0,0,73,73,42,0,8,0,0,0,0,0,0,0,0,0];
