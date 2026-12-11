import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI, raw RGB8: Gray has only the red/gray channel.

it.each([
    { channel: "R", expected: "000000c0c0c0" },
    { channel: "G", expected: "505050909090" },
    { channel: "B", expected: "505050909090" },
    { channel: undefined, expected: "000000c0c0c0" },
])(`sync: edge respects the logical Gray channel ($channel)`, async ({ channel, expected }) => {

    const args = ["xc:#505050", "xc:#909090", "+append", "-colorspace", "Gray",
        "-seed", "3", "-virtual-pixel", "edge", ...(channel ? ["-channel", channel] : []),
        "-edge", "1", "+channel", "-depth", "8", "rgb:-"];
    const chunks: Uint8Array[] = [];
    let stderr = "";
    const result = runMagickCliSync(args, new Map());
    stderr = String(result.stderr);
    expect({ exitCode: result.exitCode, stderr }).toEqual({ exitCode: 0, stderr: "" });
    const output = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : Buffer.concat(chunks);
    expect(Buffer.from(output).toString("hex")).toBe(expected);
});
