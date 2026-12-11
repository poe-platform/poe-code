import { expect, it } from "vitest";

import { runIdentifyCliSync } from "./index.js";

// Native ImageMagick: 1x1 red/blue GIF, delays 20/30, Background/Previous disposal.
const gif = Buffer.from("R0lGODlhAQABAPAAAP8AAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQIFAAAACwAAAAAAQABAAACAkQBACH5BAweAAAALAAAAAABAAEAgAAA/wAAAAICRAEAOw==", "base64");

  it(`sync: reports stored GIF disposal for each selected frame`, async () => {
    const files = new Map([["/frames.gif", gif]]);

    for (const [path, expected] of [
      ["/frames.gif", "0:20:Background;1:30:Previous;"],
      ["/frames.gif[1]", "1:30:Previous;"],
      ["/frames.gif[0]", "0:20:Background;"]
    ] as const) {
      for (const ping of [[], ["-ping"]]) {
        const args = [...ping, "-format", "%s:%T:%D;", path];
        let result;
        {
          result = runIdentifyCliSync(args, files);
        }
        expect(result).toEqual({ exitCode: 0, stdout: expected, stderr: "" });
      }
    }
  });
