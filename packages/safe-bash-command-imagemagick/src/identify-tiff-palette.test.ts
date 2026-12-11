import { expect, it } from "vitest";

import { runIdentifyCliSync } from "./index.js";
import fixtures from "./identify-tiff-palette-fixtures.json" with { type: "json" };

// Big-endian, uncompressed 17x1 TIFFs with packed indices and full RGB ColorMaps.
// The odd width exercises row padding; every palette entry is used.

    for (const { bits, base64 } of fixtures) {
        it(`reports ${bits}-bit TIFF source depth and palette (sync)`, async () => {
            const bytes = Buffer.from(base64, "base64"), path = "/palette.tiff";
            const files = new Map([[path, bytes]]);

            const run = (args: string[]) => runIdentifyCliSync(args, files);
            expect(await run([path])).toEqual({ exitCode: 0, stderr: "",
                stdout: `${path} TIFF 17x1 17x1+0+0 ${bits}-bit sRGB ${2 ** bits}c ${bytes.length}B 0.000u 0:00.000\n` });
            expect(await run(["-format", "%z|%[type]|%k|%[channels]", path])).toEqual({
                exitCode: 0, stderr: "", stdout: `${bits}|Palette|${2 ** bits}|srgb  4.0`
            });
        });
    }
