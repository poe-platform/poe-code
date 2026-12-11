import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7 Q16-HDRI retains PGM's grayscale type through solarize.

    for (const depth of [8, 16]) {
        for (const format of ["pgm", "ppm"]) {
            it.each([[], ["-normalize"], ["-contrast-stretch", "10%x10%"]])(
                `sync: stretches solarized ${depth}-bit ${format}: %j`, async (...operation) => {
                    const values = depth === 8 ? [0, 64, 255] : [0, 16385, 65535];
                    const samples = format === "pgm" ? values : values.flatMap(value => [value, value, value]);
                    const input = Buffer.concat([Buffer.from(`${format === "pgm" ? "P5" : "P6"}\n3 1\n${2 ** depth - 1}\n`),
                        Buffer.from(samples.flatMap(value => depth === 8 ? [value] : [value >>> 8, value & 255]))]);
                    const argv = ["input." + format, "-channel", "G", "-solarize", "50%", "+channel", ...operation, "-depth", String(depth), "-endian", "MSB", "rgb:out"];
                    const files = new Map([["input." + format, input as Uint8Array]]);

                    const stderr = "";
                    const result = runConvertCliSync(argv, files);
                    expect(result.exitCode, typeof result.stderr === "string" ? result.stderr : stderr).toBe(0);
                    const output = files.get("out")!;
                    const expected = depth === 8
                        ? operation.length === 0 ? "000000404040ff00ff" : format === "pgm" ? "000000404040ffffff" : "000000e1e1e1ff00ff"
                        : operation.length === 0 ? "000000000000400140014001ffff0000ffff" : format === "pgm" ? "000000000000400140014001ffffffffffff" : "000000000000e0b3e0b3e0b3ffff0000ffff";
                    expect(Buffer.from(output).toString("hex")).toBe(expected);
                });
        }
    }
