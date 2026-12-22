import { expect, it } from "vitest";
import { decodePngImage, encodePngImage } from "./png.js";
import { encodePngFromStorage } from "./png-storage.js";
import reference from "./png8-high-depth.json";

for (const retained of [false, true])
for (const interlace of [false, true])
it.each(reference.cases)(`rounds high-depth PNG8 samples: $name, retained=${retained}, interlace=${interlace}`, async ({ input, rgba, paletteEntries }) => {
  const image = decodePngImage(Buffer.from(input, "hex"));
  const original = image.data16!.slice();
  const options = { pngCoder: "png8" as const, pngInterlace: interlace };
  let output: Uint8Array;
  if (retained) {
    const backing = Buffer.concat([image.data, new Uint8Array(image.data16!.buffer)]);
    const storage = {
      allocate() { return 0; },
      async write() {},
      async read(offset: number, length: number) { return backing.subarray(offset, offset + length); }
    };
    const chunks: Uint8Array[] = [];
    for await (const chunk of encodePngFromStorage({ ...image, position: 0, storedData16: { position: image.data.length, length: image.data16!.length } }, storage, new AbortController().signal, options)) chunks.push(chunk);
    output = Buffer.concat(chunks);
  } else output = encodePngImage(image, options);
  expect(Array.from(output.slice(24, 26))).toEqual([8, 3]);
  const decoded = decodePngImage(output);
  expect(Array.from(decoded.data)).toEqual(rgba);
  expect(decoded.pngPalette!.bytes.length / 3).toBe(paletteEntries);
  expect(image.data16).toEqual(original);
});
