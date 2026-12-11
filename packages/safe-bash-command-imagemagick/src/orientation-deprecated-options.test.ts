import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: plus forms fail with 1; unknown options fail with 11.

    for (const destination of ["-", "out"]) {
        it.each([
            { option: "+auto-orient", exitCode: 1, hex: "" },
            { option: "+transpose", exitCode: 1, hex: "" },
            { option: "+transverse", exitCode: 1, hex: "" },
            { option: "-auto-orient", exitCode: 0, hex: "112233445566" },
            { option: "-transpose", exitCode: 0, hex: "114422553366" },
            { option: "-transverse", exitCode: 0, hex: "663355224411" },
            { option: "+bogus", exitCode: 11, hex: "" }
        ])(`matches native status and gray output for $option (sync, ${destination})`, async ({ option, exitCode, hex }) => {
            const original = new TextEncoder().encode("KEEP");
            const input = Buffer.from("50350a3320320a3235350a112233445566", "hex");
            const files = new Map<string, Uint8Array>([["in.pgm", input], ["out", original]]);

            const args = ["in.pgm", option, "-depth", "8", `gray:${destination}`];
            const stdout: Uint8Array[] = [];

            const result = runConvertCliSync(args, files);
            expect(result.exitCode).toBe(exitCode);
            expect(result.stderr).toBe(exitCode === 0 ? ""
                : exitCode === 1 ? `magick: option deprecated, unable to execute '${option}' at CLI arg 2\n`
                    : `magick: unrecognized option '${option}'\n`);
            const pixels = Uint8Array.from(Buffer.from(hex, "hex"));
            const output = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array
                ? result.stdoutBytes : typeof result.stdout === "string"
                    ? new TextEncoder().encode(result.stdout) : Buffer.concat(stdout);
            expect(Array.from(output)).toEqual(exitCode === 0 && destination === "-" ? Array.from(pixels) : []);
            expect(files.get("out"))
                .toEqual(exitCode === 0 && destination === "out" ? pixels : original);
        });
    }
