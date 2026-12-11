import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

    it.each([
        { name: "active extraction", reads: ["-extract", "1x1+1+0", "mpr:a"], expected: "1x1:srgb(0,0,255);" },
        { name: "inline extraction", reads: ["mpr:a[1x1+1+0]"], expected: "1x1:srgb(0,0,255);" },
        { name: "inline geometry overrides extraction", reads: ["-extract", "1x1+1+0", "mpr:a[1x1+0+0]"], expected: "1x1:srgb(255,0,0);" },
        { name: "saved pixels survive extraction", reads: ["-extract", "1x1+1+0", "mpr:a", "+extract", "mpr:a"], expected: "1x1:srgb(0,0,255);2x1:srgb(255,0,0);" },
    ])(`applies MPR read geometry: $name, sync`, async ({ reads, expected }) => {

        const args = ["xc:red", "xc:blue", "+append", "-write", "mpr:a", "+delete", ...reads, "-format", "%wx%h:%[pixel:p{0,0}];", "info:"];

        const result = runMagickCliSync(args, new Map());
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        expect(result.stdout).toBe(expected);
    });
