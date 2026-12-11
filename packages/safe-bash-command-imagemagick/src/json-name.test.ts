import { createMemoryFuseFileSystem, writeFuseFile, mkdirFusePath } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

    it.each(["xc:red", "in.ppm", "images/in.ppm"])(`reports native JSON source names (sync, %s)`, async source => {
        const ppm = new Uint8Array([...new TextEncoder().encode("P6\n2 1\n255\n"), 10, 20, 30, 90, 110, 130]);
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        const files = new Map([["in.ppm", ppm], ["images/in.ppm", ppm]]);
        await writeFuseFile(fs, "/in.ppm", ppm);
        await mkdirFusePath(fs, "/images");
        await writeFuseFile(fs, "/images/in.ppm", ppm);
        const argv = [source, "json:-"];
        let result;
        {
            result = runMagickCliSync(argv, files);
        }
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        // Parsed fields from native ImageMagick 7.1.2-35 Q16-HDRI.
        expect(JSON.parse(result.stdout)).toMatchObject([{ image: {
            name: source, baseName: source === "xc:red" ? "red" : "in.ppm",
            format: source === "xc:red" ? "XC" : "PPM",
            geometry: { width: source === "xc:red" ? 1 : 2, height: 1, x: 0, y: 0 }
        } }]);
    });
