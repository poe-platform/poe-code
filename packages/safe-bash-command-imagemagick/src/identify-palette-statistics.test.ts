import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { runIdentifyCli, runIdentifyCliSync } from "./index.js";
import fixtures from "./identify-palette-statistics-fixtures.json" with { type: "json" };

// PNGSuite ibasn3p04.png, plus a control with PLTE entry 10 green changed 68 -> 69.
// ImageMagick 7.1.2 Q16-HDRI: effective depth changes, statistics retain source range.
for (const route of ["sync", "map", "sdk"] as const) {
    it.each(fixtures)(`reports palette depth and statistics for $name (${route})`, async ({ png, depth, statistics }) => {
        const bytes = Buffer.from(png, "base64"), path = "/input.png";
        const files = new Map([[path, bytes]]), filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, path, bytes);
        const identify = (args: string[]) => route === "sync" ? runIdentifyCliSync(args, files)
            : runIdentifyCli(args, route === "map" ? files : { filesystem:filesystem, cwd: "/" });
        const verbose = await identify(["-verbose", path]);
        expect(verbose).toMatchObject({ exitCode: 0, stderr: "" });
        expect(verbose.stdout).toContain(`  Depth: ${depth}-bit\n`);
        expect(verbose.stdout).toContain(statistics);
        expect((await identify([path])).stdout).toContain("8-bit sRGB");
        expect((await identify(["-format", "%z|%[bit-depth]", path])).stdout).toBe(depth === "4" ? "4|4" : "4|8");
    });
}
