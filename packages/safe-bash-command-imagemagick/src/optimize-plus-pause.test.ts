import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast/portable";

import { runConvertCliSync } from "./index.js";

// Native ImageMagick: red/8, red/7, blue/13, blue/21; loop 4.
const input = Buffer.from("R0lGODlhAwABAPAAAP8AAAAAACH/C05FVFNDQVBFMi4wAwEDAAAh+QQACAAAACwAAAAAAwABAAACAoQLACH5BAAHAAAALAAAAAADAAEAAAIChAsAIfkEAA0AAAAsAAAAAAMAAQCAAAD/AAAAAgKECwAh+QQAFQAAACwAAAAAAwABAIAAAP8AAAACAoQLADs=", "base64");

  it.each([2, 3])(`sync writes a transparent OptimizePlus pause in %i frames`, async frames => {
    const files = new Map<string, Uint8Array>([["in.gif", input]]);

    const args = [`in.gif[0-${frames - 1}]`, "-layers", "OptimizePlus", "out.gif"];
    const result = runConvertCliSync(args, files);
    expect(result.exitCode).toBe(0);
    const bytes = files.get("out.gif")!;
    expect(decodeImage(bytes, { page: 1, coalesce: false })).toMatchObject({
      width: 1, height: 1, virtualCanvas: { width: 3, height: 1, x: 0, y: 0 },
      data: new Uint8Array(4), disposal: 1,
    });
    expect(decodeImage(bytes, { animated: true })).toMatchObject({
      delay: [80, 70, 130].slice(0, frames), loop: 4,
      data: decodeImage(input, { animated: true }).data.slice(0, frames * 3 * 4),
    });
  });
