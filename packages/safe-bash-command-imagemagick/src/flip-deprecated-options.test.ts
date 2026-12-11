import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: plus forms fail with 1; unknown options fail with 11.

    for (const destination of ["-", "out"]) {
        it.each([
            { option: "+flip", exitCode: 1 },
            { option: "+flop", exitCode: 1 },
            { option: "-flop", exitCode: 0 },
            { option: "+bogus", exitCode: 11 }
        ])(`matches native status and RGB output for $option (sync, ${destination})`, async ({ option, exitCode }) => {
            const original = new TextEncoder().encode("KEEP");
            const files = new Map([["out", original]]);

            const args = ["xc:red", "xc:blue", "+append", option, "-depth", "8", `rgb:${destination}`];
            const stdout: Uint8Array[] = [];

            const result = runConvertCliSync(args, files);
            expect(result.exitCode).toBe(exitCode);
            expect(result.stderr).toBe(exitCode === 0 ? ""
                : exitCode === 1 ? `magick: option deprecated, unable to execute '${option}'\n`
                    : `magick: unrecognized option '${option}'\n`);
            const pixels = Uint8Array.from([0, 0, 255, 255, 0, 0]);
            const output = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array
                ? result.stdoutBytes : typeof result.stdout === "string"
                    ? new TextEncoder().encode(result.stdout) : Buffer.concat(stdout);
            expect(Array.from(output)).toEqual(exitCode === 0 && destination === "-" ? Array.from(pixels) : []);
            expect(files.get("out"))
                .toEqual(exitCode === 0 && destination === "out" ? pixels : original);
        });
    }
