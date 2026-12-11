import { expect, it } from "vitest";

import { decodePngImage, encodePngImage } from "@poe-code/image-ast";
import { runMagickCliSync } from "./index.js";

for (const gray of [true, false])
for (const writes of [1, 2])
for (const depth of [1, 2, 4, 8, 16])
for (const regard of [false, true])
it(`sync: writes grayscale-alpha depth ${depth}, gray=${gray}, writes=${writes}, regard=${regard}`, async () => {
  const data16 = Uint16Array.of(3545, gray ? 3545 : 63579, 3545, 30000, 63579, 63579, 63579, 170);
  const data = Uint8Array.from(data16, value => Math.round(value / 257));
  const input = encodePngImage({ width: 2, height: 1, data, data16, bitsPerSample: 16,
    format: "png", space: gray ? "b-w" : "srgb", channels: gray ? 2 : 4, depth: "ushort", density: 72, hasAlpha: true });
  const sentinel = Buffer.from("QA destination sentinel");
  const files = new Map([["/input.png", input], ["/output.png", sentinel]]);

  const argv = ["/input.png", ...(regard ? ["-regard-warnings"] : []),
    "-define", "png:color-type=4", "-define", `png:bit-depth=${depth}`, ...(writes === 2 ? ["-write", "/intermediate.png"] : []), "/output.png"];

  const result = runMagickCliSync(argv, files);
  expect(result.exitCode).toBe((depth < 8 || !gray) && regard ? 1 : 0);
  expect(result.stderr).toBe(depth < 8 || !gray ? "magick: Cannot write image with defined png:bit-depth or png:color-type\n".repeat(writes) : "");
  const output = files.get("/output.png")!;
  expect(Array.from(output.slice(24, 26))).toEqual([Math.max(8, depth), gray ? 4 : 6]);
  const decoded = decodePngImage(output);
  expect(depth === 16 ? decoded.data16 : decoded.data).toEqual(depth === 16 ? data16 : data);
  expect(files.get("/input.png")).toEqual(input);
});
