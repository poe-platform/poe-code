import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: gray virtual pixels use half the quantum range.

it.each([
    ["gray", "000000b4b4b4"],
    ["edge", "000000c0c0c0"],
    ["white", "000000000000"],
])(`sync: edge matches native %s virtual pixels`, async (method, expected) => {

    const files = new Map<string, Uint8Array>();
    const args = ["xc:#505050", "xc:#909090", "+append", "-virtual-pixel", method!, "-edge", "1", "-depth", "8",
        "rgb:/out.raw"];

    const result = runMagickCliSync(args, files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    expect(Buffer.from(files.get("/out.raw")!).toString("hex")).toBe(expected);
});
