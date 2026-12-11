import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI, RGB8 input, raw big-endian RGB output.

for (const width of [2, 1026])
it.each([
  { operation: "Xor", depth: 8, edit: true, expected: "1c103c381809" },
  { operation: "And", depth: 16, edit: true, expected: "00081000040c4208660c8200" },
  { operation: "Or", depth: 16, edit: true, expected: "1bba1fd63fde7a5a7e7e8ab2" },
  { operation: "Xor", depth: 16, edit: true, expected: "1bb20fd63bd23852187208b2" },
  { operation: "Max", depth: 16, edit: true, expected: "11b81bc225cc6208761c8a30" },
  { operation: "Xor", depth: 16, edit: false, expected: "000000000000000000000000" },
])(`sync: $operation preserves working samples (depth=$depth, edit=$edit, width=${width})`, async ({ operation, depth, edit, expected }) => {
  const pixels = [10, 20, 30, 90, 110, 130];
  const input = new Uint8Array([...new TextEncoder().encode(`P6\n${width} 1\n255\n`), ...Array.from({ length: width * 3 }, (_, index) => pixels[index % pixels.length]!)]);
  const files = new Map([["/in.ppm", input]]);

  const args = ["/in.ppm", "(", "+clone", ...(edit ? ["-evaluate", "Add", "3%"] : []), ")", "-evaluate-sequence", operation, "-depth", String(depth), "-endian", "MSB", "rgb:/out.rgb"];
  const result = runConvertCliSync(args, files);
  expect(result).toMatchObject({ exitCode: 0 });
  const output = files.get("/out.rgb")!;
  expect(Buffer.from(output).toString("hex")).toBe(expected.repeat(width / 2));
});
