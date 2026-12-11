import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

    for (const operator of ["-level-colors", "+level-colors"] as const) {
        const mapped = operator === "-level-colors" ? "3ebf3ebf3ebfffff" : "764376437643ffff";
        it.each([
            { channel: "Red", expected: mapped },
            { channel: "Gray", expected: mapped },
            { channel: "Green", expected: "666666666666ffff" },
            { channel: "Blue", expected: "666666666666ffff" },
            { channel: "Alpha", expected: "666666666666ffff" },
            { channel: "RGB", expected: mapped },
            { channel: "default", expected: mapped },
            { channel: "Red", expected: "Gray|gray  1.0", info: true },
        ])(`sync: ${operator} preserves the single gray channel with $channel ($expected)`, async ({ channel, expected, info }) => {
            const files = new Map<string, Uint8Array>();

            const argv = ["xc:gray40", ...(channel === "default" ? [] : ["-channel", channel]),
                operator, "gray30,gray70", "+channel", ...(info
                    ? ["-format", "%[colorspace]|%[channels]", "info:"]
                    : ["-depth", "16", "-endian", "MSB", "rgba:/out.raw"])];

            const result = runMagickCliSync(argv, files);
            expect(result.exitCode).toBe(0);
            expect(result.stderr).toBe("");
            if (info) expect(result.stdout).toBe(expected);
            else {
                const output = files.get("/out.raw")!;
                expect(Buffer.from(output).toString("hex")).toBe(expected);
            }
        });
    }
