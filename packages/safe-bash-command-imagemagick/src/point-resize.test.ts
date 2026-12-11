import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

for (const alpha of [false, true])
it(`matches native point-filter circle downscaling: sync, alpha=${alpha}`, async () => {
    // ImageMagick 7.1.2: -size 32x24 xc:black -fill white -draw 'circle 16,12 24,12'.
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/input.png", readFileSync(new URL(alpha ? "./fixtures/circle-alpha.png" : "./fixtures/circle.png", import.meta.url)));
    const args = ["/input.png", "-filter", "point", "-resize", "7x5!", "/output.png"];

    const files = new Map([["/input.png", await readFuseFile(fs, "/input.png")]]);
    const result = runConvertCliSync(args, files);
    expect(result.exitCode).toBe(0);
    const output = decodeImage(files.get("/output.png")!);
    expect([output.width, output.height]).toEqual([7, 5]);
    // Native: circle.png -filter point -resize '7x5!' output.png.
    expect([...output.data]).toEqual([
        0, 0, 0, 0, 0, 0, 0,
        0, 0, 255, 255, 255, 0, 0,
        0, 0, 255, 255, 255, 0, 0,
        0, 0, 255, 255, 255, 0, 0,
        0, 0, 0, 0, 0, 0, 0
    ].flatMap(value => [value, value, value, alpha ? value : 255]));
});
