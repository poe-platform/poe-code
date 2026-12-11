import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI, 7x5 row-major gray bytes.
const nearest = "7f7f7f7f7f7f7f7f7f7f7f7f7f7f7f7f00000000007f7f00000000007f7f7f00007f7f";
const bilinear = "7f7f7f7f7f7f7f7f7f7f68687f7a7f7f00000000237f7f00000000237f7c4600004677";

    it.each([
        { background: "white", interpolation: "nearest", virtualPixel: "background", channel: "10", implode: true, expected: nearest },
        { background: "red", interpolation: "nearest", virtualPixel: "background", channel: "10", implode: true, expected: nearest },
        { background: "white", interpolation: "bilinear", virtualPixel: "background", channel: "10", implode: true, expected: bilinear },
        { background: "red", interpolation: "bilinear", virtualPixel: "background", channel: "10", implode: true, expected: bilinear },
        { background: "black", interpolation: "nearest", virtualPixel: "background", channel: "10", implode: true, expected: nearest },
        { background: "white", interpolation: "nearest", virtualPixel: "edge", channel: "10", implode: true, expected: "7f".repeat(35) },
        { background: "white", interpolation: "nearest", virtualPixel: "background", channel: "R", implode: true, expected: "00000000000000000000000000000000ffffffffff0000ffffffffff000000ffff0000" },
        { background: "white", interpolation: "nearest", virtualPixel: "background", channel: "10", implode: false, expected: "7f".repeat(35) },
    ])(`sync: $background $interpolation $virtualPixel channel $channel implode=$implode`, async ({ background, interpolation, virtualPixel, channel, implode, expected }) => {
        const files = new Map<string, Uint8Array>();

        const args = ["-size", "7x5", "xc:black", "xc:black", "xc:black", "xc:white", "xc:gray50", "-combine",
            "-background", background, "-virtual-pixel", virtualPixel, "-interpolate", interpolation,
            ...(implode ? ["-implode", "3"] : []), "-channel", channel, "-separate", "+channel", "-depth", "8", "gray:/out"];

        const result = runMagickCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const output = files.get("/out")!;
        expect(Buffer.from(output).toString("hex")).toBe(expected);
    });
