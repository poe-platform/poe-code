import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI, 8-bit MSB RGB output.

    it.each([
        ["x30", 1, "4b454550"],
        ["10+30", 1, "4b454550"],
        ["1e", 1, "4b454550"],
        ["1.2.3", 1, "4b454550"],
        ["bogus", 1, "4b454550"],
        ["0x9", 0, "044b93069af1cad83b"],
        ["0X9", 0, "044b93069af1cad83b"],
        ["0e+0x9e0", 0, "044b93069af1cad83b"],
        ["10x30+2", 0, "0360bd06c7ffffff4b"],
    ] as const)(`sync: validates brightness-contrast %s before replacing output`, async (geometry, exitCode, expected) => {
        const input = new TextEncoder().encode("P3\n3 1\n255\n15 80 145 17 152 231 195 208 65\n");
        const destination = new TextEncoder().encode("KEEP");
        const files = new Map([["a.ppm", input], ["out", destination]]);

        const argv = ["a.ppm", "-brightness-contrast", geometry, "-endian", "MSB", "-depth", "8", "rgb:out"];

        const result = runConvertCliSync(argv, files);
        const output = files.get("out")!;
        expect(result.exitCode).toBe(exitCode);
        expect(Buffer.from(output).toString("hex")).toBe(expected);
        if (exitCode) expect(result.stderr).toContain("invalid argument for option '-brightness-contrast'");
    });
