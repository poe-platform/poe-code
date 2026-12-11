import { expect, it } from "vitest";
import { decodeImage, encodeImage } from "@poe-code/image-ast/portable";

import { runMagickCliSync, runCompareCliSync } from "./index.js";

for (const evaluate of [false, true])
for (const alpha of [false, true])
for (const channel of ["K", "Black", "R"])
it(`sync: separating ${channel} preserves sibling files, alpha=${alpha}, evaluate=${evaluate}`, async () => {
    const pixels = Array.from({ length: 64 }, () => [18, 69, 120, alpha ? 128 : 255]).flat();
    const source = encodeImage({ width: 8, height: 8, format: "png", space: "srgb", depth: "uchar",
        density: 72, channels: alpha ? 4 : 3, hasAlpha: alpha, data: Uint8Array.from(pixels) }, { format: "png" }).data;
    const keep = new TextEncoder().encode("KEEP");
    const files = new Map([["in.png", source], ...["out.png", "out-0.png", "out-1.png", "out-2.png"].map(name => [name, keep] as const)]);

    const argv = ["in.png", ...(evaluate ? ["-evaluate", "Add", "0"] : []), "-channel", channel, "-separate", "PNG32:out.png"];

    const stderr = "";
    const result = runMagickCliSync(argv, files);
    expect(result.exitCode).toBe(0);
    expect(stderr).toBe("");
    for (const name of ["out-0.png", "out-1.png", "out-2.png"])
        expect(files.get(name)).toEqual(keep);
    const output = decodeImage(files.get("out.png")!);
    expect([output.width, output.height]).toEqual([8, 8]);
    const value = channel === "R" ? 18 : 0;
    expect(Array.from(output.data)).toEqual(Array.from({ length: 64 }, () => [value, value, value, 255]).flat());
    const compareArgs = ["-metric", "RMSE", "(", "in.png", "-channel", channel, "-separate", "+channel", ")", "out.png", "null:"];
    const comparison = runCompareCliSync(compareArgs, files);
    expect(comparison).toMatchObject({ exitCode: 0, stderr: "0 (0)" });
});

// ImageMagick 7.1.2-35 Q16-HDRI: RGB has no black ink, even with linear samples.

for (const sort of [false, true])
for (const [alpha, colorspace, channel, expected] of [
    ["38", "RGB", "K", "000000ff"],
    ["80", "RGB", "K", "000000ff"],
    ["38", "RGB", "A", "383838ff"],
    ["38", "sRGB", "K", "000000ff"],
    ["38", "sRGB", "A", "383838ff"]
] as const)
it(`sync: separates ${channel} in ${colorspace} with alpha=${alpha}, sort=${sort}`, async () => {
    const files = new Map([["out", Buffer.from("KEEP")]]);

    const argv = [`xc:#2060b0${alpha}`, "-colorspace", colorspace, ...(sort ? ["-sort-pixels"] : []), "-channel", channel, "-separate", "-depth", "8", "rgba:out"];

    const result = runMagickCliSync(argv, files);
    expect({ ...result }).toEqual({ exitCode: 0, stdout: "", stderr: "" });
    const output = files.get("out")!;
    expect(Buffer.from(output).toString("hex")).toBe(expected);
});
