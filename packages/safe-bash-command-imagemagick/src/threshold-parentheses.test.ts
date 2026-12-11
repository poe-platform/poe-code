import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

    for (const format of ["P5", "P6"]) {
        for (const operator of ["-black-threshold", "-white-threshold"]) {
            it.each(["50%", "(50%)", "32768", "(32768)"])(`sync: ${format} ${operator} %s applies the cutoff`, async threshold => {
                const samples = [0, 64, 127, 192, 255];
                const input = Buffer.concat([
                    Buffer.from(`${format}\n5 1\n255\n`),
                    Buffer.from(format === "P5" ? samples : samples.flatMap(value => [value, value, value])),
                ]);
                const files = new Map<string, Uint8Array>([["input.pnm", input]]);

                const argv = ["input.pnm", "-channel", "RGB", operator, threshold, "-depth", "8", "rgb:output"];

                const result = runConvertCliSync(argv, files);
                expect(result.exitCode).toBe(0);
                expect(result.stderr).toBe("");
                const output = files.get("output")!;
                // Native ImageMagick 7.1.2 Q16-HDRI output for the same PGM/PPM bytes and arguments.
                expect(Buffer.from(output).toString("hex")).toBe(operator === "-black-threshold"
                    ? "000000000000000000c0c0c0ffffff"
                    : "0000004040407f7f7fffffffffffff");
            });
        }
    }
