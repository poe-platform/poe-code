import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { decodeImage, encodeImage } from "@poe-code/image-ast";

import { runMagickCliSync } from "./index.js";

  it(`uses the deblocked WebP encoder for the radial gradient (sync)`, async () => {
    const input = readFileSync(new URL("./fixtures/image-ast/webp/radial-gradient.png", import.meta.url));
    const source = decodeImage(input);
    const expected = encodeImage(source, { format: "webp", quality: 75, lossless: false }).data;

    const files = new Map<string, Uint8Array>([["/in.png", input]]);
    for (const quality of [[], ["-quality", "75"]]) {
      const argv = ["/in.png", ...quality, "/out.webp"];

      const result = runMagickCliSync(argv, files);
      expect(result.exitCode).toBe(0);
      const output = files.get("/out.webp")!;
      expect(output).toEqual(expected);
    }
  });
