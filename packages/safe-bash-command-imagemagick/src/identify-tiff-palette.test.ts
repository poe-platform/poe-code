import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { runIdentifyCli, runIdentifyCliSync } from "./index.js";
import fixtures from "./identify-tiff-palette-fixtures.json" with { type: "json" };

// Big-endian, uncompressed 17x1 TIFFs with packed indices and full RGB ColorMaps.
// The odd width exercises row padding; every palette entry is used.
for (const route of ["sync", "map", "retained"] as const) {
    for (const { bits, base64 } of fixtures) {
        it(`reports ${bits}-bit TIFF source depth and palette (${route})`, async () => {
            const bytes = Buffer.from(base64, "base64"), path = "/palette.tiff";
            const files = new Map([[path, bytes]]), filesystem = createMemoryFuseFileSystem();
            onTestFinished(() => filesystem.destroy());
            await writeFuseFile(filesystem, path, bytes);
            const run = (args: string[]) => route === "sync" ? runIdentifyCliSync(args, files)
                : runIdentifyCli(args, route === "map" ? files : { filesystem:filesystem, cwd: "/" });
            expect(await run([path])).toEqual({ exitCode: 0, stderr: "",
                stdout: `${path} TIFF 17x1 17x1+0+0 ${bits}-bit sRGB ${2 ** bits}c ${bytes.length}B 0.000u 0:00.000\n` });
            expect(await run(["-format", "%z|%[type]|%k|%[channels]", path])).toEqual({
                exitCode: 0, stderr: "", stdout: `${bits}|Palette|${2 ** bits}|srgb  4.0`
            });
        });
    }
}
