import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI distinguishes deprecated plus forms from unknown options.

    for (const destination of ["-", "out"]) {
        it.each([
            { option: "+auto-level", exitCode: 1 },
            { option: "+auto-gamma", exitCode: 1 },
            { option: "+normalize", exitCode: 1 },
            { option: "-garbage", exitCode: 11 }
        ])(`matches native status and output for $option (sync, ${destination})`, async ({ option, exitCode }) => {
            const original = new TextEncoder().encode("KEEP");
            const files = new Map([["out", original]]);

            const args = ["xc:red", option, "-depth", "8", `rgb:${destination}`];

            const result = runConvertCliSync(args, files);
            expect(result.exitCode).toBe(exitCode);
            expect(result.stdout).toBe("");
            expect("stdoutBytes" in result ? result.stdoutBytes?.length ?? 0 : 0).toBe(0);
            expect(result.stderr).toBe(exitCode === 1 ? `magick: option deprecated, unable to execute '${option}'\n`
                : `magick: unrecognized option '${option}'\n`);
            expect(files.get("out"))
                .toEqual(original);
        });
    }
