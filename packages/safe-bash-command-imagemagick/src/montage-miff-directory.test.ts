import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runMagickCliSync } from "./index.js";

    it.each([{ options: [] }, { options: ["-thumbnail", "100%"] }, { options: ["-reverse"] }, { options: ["-geometry", "4x3+2+1"] }])(`sync saves montage geometry and ordered directory: %j`, async ({ options }) => {
        const files = new Map([
            ["a.ppm", new TextEncoder().encode("P3\n2 1\n255\n255 0 0 255 0 0\n")],
            ["b.ppm", new TextEncoder().encode("P3\n1 2\n255\n0 0 255 0 0 255\n")]
        ]);

        const args = ["montage", ...files.keys(), "-depth", "8", "-mode", "Concatenate", "-tile", "2x1", ...options, "result.miff"];

        const result = runMagickCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const bytes = files.get("result.miff")!;
        const directory = options.includes("-reverse") ? ["b.ppm", "a.ppm"] : ["a.ppm", "b.ppm"];
        const fixed = options.includes("-geometry");
        const geometry = fixed ? "8x5+0+0" : "2x2+0+0";
        expect(Buffer.from(bytes).toString("latin1")).toContain(`montage=${geometry}\n`);
        expect(Buffer.from(bytes).toString("latin1")).toContain(`:\x1a${directory.join("\xff")}\xff\x00`);
        expect(decodeImage(bytes)).toMatchObject({ width: fixed ? 16 : 3, height: fixed ? 5 : 2, montage: { geometry, directory } });

    });
