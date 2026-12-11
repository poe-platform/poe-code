import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runMagickCliSync } from "./index.js";
import fixture from "./gif-partial-alpha-fixture.json" with { type: "json" };

  it.each(["default", "floyd", "none", "threshold"] as const)(
    `preserves native partial-alpha GIF pixels through sync (%s)`,
    async (control) => {
      const input = new Uint8Array(Buffer.from(fixture.input, "base64"));
      const files = new Map([["/in.png", input]]);

      const args = ["/in.png", ...(control === "floyd" ? ["-dither", "FloydSteinberg"] : control === "none" ? ["+dither"] : control === "threshold" ? ["-channel", "A", "-threshold", "50%", "+channel"] : []), "/out.gif"];
      const result = runMagickCliSync(args, files);
      expect(result.exitCode).toBe(0);
      const output = files.get("/out.gif")!;
      const actual = decodeImage(output), expected = decodeImage(Buffer.from(fixture.expected, "base64"));
      expect([actual.width, actual.height]).toEqual([expected.width, expected.height]);
      expect(Array.from(actual.data).filter((_, i) => i % 4 === 3)).toEqual(Array.from(expected.data).filter((_, i) => i % 4 === 3));
      for (let i = 0; i < expected.data.length; i += 4) {
        if (control === "threshold" || expected.data[i + 3]) expect(actual.data.slice(i, i + 4)).toEqual(expected.data.slice(i, i + 4));
      }
      expect(files.get("/in.png")).toEqual(input);
    }
  );
