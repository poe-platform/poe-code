import { createHash } from "node:crypto";

import { expect, it } from "vitest";
import { runMontageCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI reference raster hashes.

it.each([
  { inputs: ["-dither", "None", "-colors", "4"], hash: "006e4dca114dc5c38ba51081becb1f76ebe342b95d84a60ea022522050c8a9b2" },
  { inputs: ["+dither", "-colors", "4"], hash: "006e4dca114dc5c38ba51081becb1f76ebe342b95d84a60ea022522050c8a9b2" },
  { inputs: ["-dither", "FloydSteinberg", "-colors", "4"], hash: "426e524b6c3bcf12a869abbdcfd6bf481abf386a69c2c3165a9834ad82db944b" },
  { inputs: ["-dither", "None", "-type", "Bilevel"], hash: "9d182a6d4f61e07df0a3adc162203a21ae1899a6ce4e5033c6a9107b3712318b" },
  { inputs: ["-type", "Bilevel"], hash: "9d182a6d4f61e07df0a3adc162203a21ae1899a6ce4e5033c6a9107b3712318b" },
])(`matches native montage dithering via sync: $inputs`, async ({ inputs, hash }) => {
  const source = Buffer.concat([Buffer.from("P6\n16 4\n255\n"), Buffer.from(
    Array.from({ length: 64 }, (_, i) => {
      const x = i % 16, y = Math.floor(i / 16);
      return [x * 17, (x * 11 + y * 43) % 256, 255 - x * 13];
    }).flat()
  )]);
  const args = ["/in.ppm", ...inputs, "-tile", "1x1", "-geometry", "+0+0", "-depth", "8", "rgb:-"];

  let output: Uint8Array;
  {
    const files = new Map([["/in.ppm", source]]);
    const result = runMontageCliSync(args, files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    output = result.stdoutBytes!;
  }
  expect(output).toHaveLength(192);
  expect(createHash("sha256").update(output).digest("hex")).toBe(hash);
});
