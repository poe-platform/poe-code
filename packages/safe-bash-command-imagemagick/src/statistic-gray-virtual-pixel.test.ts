import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runMagickCliSync } from "./index.js";

// Exact decoded RGBA16 from ImageMagick 7.1.2-35 Q16-HDRI.

it.each([
    ["gray", "800080008000ffff"],
    ["white", "ffffffffffffffff"],
    ["black", "000000000000ffff"],
])(`sync: uses Q16 %s virtual pixels for Maximum`, async (virtualPixel, expected) => {
    const keep = new TextEncoder().encode("KEEP");
    const files = new Map([["/out.png", keep]]);

    const args = ["xc:black", "-virtual-pixel", virtualPixel, "-statistic", "Maximum", "3x1", "PNG64:/out.png"];
    let stderr = "";
    const result = runMagickCliSync(args, files);
    if (typeof result.stderr === "string") stderr = result.stderr;
    expect(result.exitCode, stderr).toBe(0);
    expect(stderr).toBe("");
    const output = decodeImage(files.get("/out.png")!);
    expect([output.width, output.height]).toEqual([1, 1]);
    expect(output.data16).toBeDefined();
    expect(Array.from(output.data16!, value => value.toString(16).padStart(4, "0")).join("")).toBe(expected);
});
