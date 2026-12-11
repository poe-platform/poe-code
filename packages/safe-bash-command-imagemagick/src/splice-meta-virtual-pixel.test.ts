import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: source rows, exposed row, inserted band.

it.each([
    { method: "white", channel: "Meta0", hex: "40c00000" },
    { method: "gray", channel: "Meta0", hex: "40c00000" },
    { method: "edge", channel: "Meta0", hex: "40c0c000" },
    { method: "white", channel: "R", hex: "5050ffff" },
    { method: "gray", channel: "R", hex: "505080ff" },
])(`sync: splice preserves $channel with $method virtual pixels`, async ({ method, channel, hex }) => {

    const files = new Map<string, Uint8Array>();
    const argv = ["-size", "1x2", "xc:#505050", "-duplicate", "3", "gradient:#404040-#c0c0c0", "-combine",
        "-virtual-pixel", method, "-splice", "0x2+0+3", "-channel", channel, "-separate", "+channel", "-depth", "8", "gray:/out"];

    const result = runMagickCliSync(argv, files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const output = files.get("/out")!;
    expect(Buffer.from(output).toString("hex")).toBe(hex);
});
