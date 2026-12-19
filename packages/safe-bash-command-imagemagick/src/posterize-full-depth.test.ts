import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";

import { runConvertCli, runConvertCliSync } from "./index.js";
import fixtures from "./posterize-full-depth-fixtures.json" with { type: "json" };

// ImageMagick 7.1.2-38 Q16-HDRI (@ai-ecoverse/wasm-imagemagick 7.1.2-38-1).
// All 256 input pixels fit the 8³ palette; classify associated alpha at full depth.
it.each(fixtures)("keeps full-depth $space $alpha colors when posterizing $channel", async ({ space, alpha, channel, rgba }) => {
    const raw: number[] = [];
    for (let p = 0; p < 256; p++) {
        const colors = space === "Gray" ? [p] : space === "CMYK"
            ? [p, (p + 61) % 256, (p + 122) % 256, (p + 183) % 256]
            : [p, (p + 61) % 256, (p + 122) % 256];
        raw.push(...colors, alpha === "partial" ? [0, 85, 170, 255][p % 4]! : p);
    }
    const input = Buffer.concat([
        Buffer.from(`id=ImageMagick version=1.0\nclass=DirectClass colors=0 matte=True\ncolumns=16 rows=16 depth=8\ncolorspace=${space} compression=None\n\f\n:\x1a`),
        Buffer.from(raw)
    ]);
    const files = new Map<string, Uint8Array>([["/in.miff", input]]);
    const argv = ["/in.miff", "-channel", channel, "+dither", "-posterize", "8", "-depth", "8", "rgba:/out"];
    const result = runConvertCliSync(argv, files);
    expect(result.stderr).toBe("");
    expect(result.exitCode).toBe(0);
    const expected = new Uint8Array(Buffer.from(rgba, "base64"));
    expect(files.get("/out")).toEqual(expected);
    if (space === "sRGB" && alpha === "partial" && channel === "Alpha") {
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/in.miff", input);
        const retained = await runConvertCli(argv, { filesystem, cwd: "/" });
        expect(retained.stderr).toBe("");
        expect(retained.exitCode).toBe(0);
        expect(await readFuseFile(filesystem, "/out")).toEqual(expected);
    }
});
