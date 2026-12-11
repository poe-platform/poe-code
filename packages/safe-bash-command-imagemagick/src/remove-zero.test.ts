import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast/portable";

import { runConvertCliSync } from "./index.js";

// Native: magick -size 3x1 -delay 8 xc:red -delay 0 xc:lime -delay 13 xc:blue -delay 21 xc:blue -loop 4 seq.gif
const input = Buffer.from("R0lGODlhAwABAPAAAP8AAAAAACH/C05FVFNDQVBFMi4wAwEDAAAh+QQACAAAACwAAAAAAwABAAACAoQLACH5BAAAAAAALAAAAAADAAEAgAD/AAAAAAIChAsAIfkEAA0AAAAsAAAAAAMAAQCAAAD/AAAAAgKECwAh+QQAFQAAACwAAAAAAwABAIAAAP8AAAACAoQLADs=", "base64");

  it.each([
    { selection: "in.gif", options: [], delays: [80, 0, 130, 210], colors: [0, 1, 2, 2] },
    { selection: "in.gif", options: ["-layers", "RemoveZero"], delays: [80, 130, 210], colors: [0, 2, 2] },
    { selection: "in.gif[1,0,1]", options: ["-layers", "removezero"], delays: [80], colors: [0] },
    { selection: "in.gif[2,3]", options: ["-layers", "RemoveZero"], delays: [130, 210], colors: [2, 2] },
    { selection: "in.gif[1,1]", options: ["-layers", "RemoveZero"], delays: [0, 0], colors: [1, 1] },
  ])(`sync removes only zero-delay frames: %j`, async ({ selection, options, delays, colors }) => {
    const files = new Map<string, Uint8Array>([["in.gif", input]]);

    const args = [selection, ...options, "out.gif"];

    const result = runConvertCliSync(args, files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe(delays.every(delay => delay === 0) ? "magick: animation only contains zero time delays\n" : "");
    const output = decodeImage(files.get("out.gif")!, { animated: true });
    expect(output.delay).toEqual(delays);
    // A single surviving GIF frame has no animation loop extension.
    expect(output.loop).toBe(colors.length === 1 ? undefined : decodeImage(input, { animated: true }).loop);
    expect([...output.data]).toEqual(colors.flatMap(channel => Array.from({ length: 3 }, () => [channel === 0 ? 255 : 0, channel === 1 ? 255 : 0, channel === 2 ? 255 : 0, 255]).flat()));
  });
