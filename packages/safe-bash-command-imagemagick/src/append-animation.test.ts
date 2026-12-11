import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI: first frame 17cs/Background,
// second frame 53cs/Previous. Appending keeps the first frame's controls.
const input = Buffer.from("R0lGODlhAwACAPAAAPBAEAAAACH/C05FVFNDQVBFMi4wAwEDAAAh+QQIEQAAACwAAAAAAwACAAACAoRfACH5BAw1AAAALAAAAAACAAUAgBBgwAAAAAIDhI8FADs=", "base64");

  for (const operation of ["+append", "-append"]) {
    it.each([
      { name: "original order", source: "/pair.gif", options: [], delay: 170, disposal: 2 },
      { name: "reversed order", source: "/pair.gif", options: ["-reverse"], delay: 530, disposal: 3 },
      { name: "single frame", source: "/pair.gif[0]", options: [], delay: 170, disposal: 2 },
    ])(`sync ${operation} preserves animation controls in $name`, async ({ source, options, delay, disposal }) => {
      const files = new Map<string, Uint8Array>([["/pair.gif", input]]);

      const args = [source, ...options, operation, "/out.gif"];
      const result = runMagickCliSync(args, files);
      expect(result).toMatchObject({ exitCode: 0 });
      const bytes = files.get("/out.gif")!;
      const output = decodeImage(bytes, { page: 0, coalesce: false });
      expect(output.delay).toEqual([delay]);
      expect(output.disposal).toBe(disposal);
      expect([output.width, output.height]).toEqual(source.endsWith("[0]") ? [3, 2] : operation === "+append" ? [5, 5] : [3, 7]);
    });
  }
