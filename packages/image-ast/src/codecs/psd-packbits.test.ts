import {expect, it} from "vitest";
import {decodePsdImage, decodePsdToStorage} from "./psd-input.js";

function fixture(payload: Uint8Array, width = 2, large = false) {
  const offset = large ? 48 : 42, bytes = new Uint8Array(offset + payload.length), view = new DataView(bytes.buffer);
  bytes.set([56, 66, 80, 83]);
  view.setUint16(4, large ? 2 : 1); view.setUint16(12, 1); view.setUint32(14, 1);
  view.setUint32(18, width); view.setUint16(22, 8); view.setUint16(24, 1);
  view.setUint16(large ? 42 : 38, 1);
  if (large) view.setUint32(44, payload.length); else view.setUint16(40, payload.length);
  bytes.set(payload, offset);
  return bytes;
}

for (const mode of ["buffered", "retained"] as const) {
  const decode = async (bytes: Uint8Array) => {
    if (mode === "buffered") return decodePsdImage(bytes).data;
    let backing = new Uint8Array();
    const storage = {allocate(length: number) {backing = new Uint8Array(length); return 0;},
      async read(offset: number, length: number) {return backing.subarray(offset, offset + length);},
      async write(offset: number, bytes: Uint8Array) {backing.set(bytes, offset);}};
    await decodePsdToStorage({size: bytes.length, async read(offset, length) {return bytes.subarray(offset, offset + length);}}, storage, new AbortController().signal);
    return backing;
  };
  it.each([
    {input: [128, 1, 10, 20, 128], expected: [10, 20]},
    {input: [255, 10, 128], expected: [10, 10]},
    {input: [1, 10, 20, 255], error: "Invalid PSD RLE row"},
    {input: [1, 10, 20, 0, 30], error: "Invalid PSD RLE row"},
    {input: [2, 10, 20, 30], error: "Invalid PSD RLE row"},
    {input: [254, 10], error: "Invalid PSD RLE row"},
    {input: [2, 10, 20], error: "Invalid PSD RLE row"},
    {input: [0, 10, 255], error: "Invalid PSD RLE row"},
    {input: [0, 10, 128], error: "Truncated PSD RLE row"}
  ])(`preserves exact PSD row bounds and trailing no-op packets (${mode}, $input)`, async item => {
    const bytes = fixture(Uint8Array.from(item.input));
    if (item.error) await expect(decode(bytes)).rejects.toThrow(item.error);
    else expect(await decode(bytes)).toEqual(Uint8Array.from(item.expected!.flatMap(v => [v, v, v, 255])));
  });
  it(`decodes a PSB row across bounded Wasm windows (${mode})`, async () => {
    const payload: number[] = [];
    for (let at = 0; at < 70000; at += 128) {
      const count = Math.min(128, 70000 - at); payload.push(count - 1);
      for (let i = 0; i < count; i++) payload.push((at + i) % 256);
    }
    const result = await decode(fixture(Uint8Array.from(payload), 70000, true));
    expect(result.length).toBe(280000);
    expect(result.every((value, i) => value === (i % 4 === 3 ? 255 : Math.floor(i / 4) % 256))).toBe(true);
  });
}
