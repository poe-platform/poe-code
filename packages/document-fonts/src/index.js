import data from "./cjk-data.js";
import { CJK_FONT_BLOCKS } from "./cjk-blocks.js";
import { unzlibSync } from "fflate";

export const cjkFontLength = data.length;

function decode(base64, length) {
  const text = atob(base64);
  const compressed = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) compressed[i] = text.charCodeAt(i);
  const native = globalThis.process?.getBuiltinModule?.("node:zlib");
  const bytes = native ? native.inflateSync(compressed, { maxOutputLength: length })
    : unzlibSync(compressed, { out: new Uint8Array(length) });
  if (bytes.length !== length) throw new Error("Invalid bundled CJK data length");
  return bytes;
}

export function decodeCjkFont() {
  const patch = decode(data.base64, data.decodedLength);
  const view = new DataView(patch.buffer, patch.byteOffset, patch.byteLength);
  let cursor = 0;
  const read = () => { const value = view.getUint32(cursor, true); cursor += 4; return value; };
  if (read() !== cjkFontLength) throw new Error("Invalid bundled CJK font length");
  const groups = read(), literals = read();
  const font = new Uint8Array(cjkFontLength);
  for (let group = 0; group < groups; group++) {
    const [length, base64] = CJK_FONT_BLOCKS[read()];
    const copies = read(), block = decode(base64, length);
    for (let copy = 0; copy < copies; copy++) {
      const to = read(), from = read(), count = read();
      font.set(block.subarray(from, from + count), to);
    }
  }
  let payload = cursor + literals * 8;
  for (let literal = 0; literal < literals; literal++) {
    const to = read(), count = read();
    font.set(patch.subarray(payload, payload + count), to);
    payload += count;
  }
  if (payload !== patch.length) throw new Error("Invalid bundled CJK patch length");
  return font;
}
