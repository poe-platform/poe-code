import { expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { runMagickCliSync } from "./index.js";

// Native ImageMagick: fit first, then clamp each axis to the original size.

    for (const operation of ["-resize", "-thumbnail", "-scale", "-sample"]) {
        it.each([
            ["80x40<", "70x46"],
            ["60x50<", "70x46"],
            ["100x40<", "70x46"],
            ["80x40^>", "70x46"],
            ["50x100^>", "70x46"],
            ["100x100<", "100x66"],
            ["40x40>", "40x26"],
            ["100x40!<", "100x46"],
            ["100x40!>", "70x40"],
            ["80<", "80x53"],
            ["x40<", "70x46"],
            ["80x40", "61x40"],
            ["80x40^", "80x53"],
        ])(`sync: ${operation} %s`, async (geometry, expected) => {
            const files = new Map<string, Uint8Array>();

            const argumentValues = createCommandArguments([
                "-size", "70x46", "xc:red", operation, geometry!, "-format", "%wx%h", "info:/out",
            ]);
            let stderr = "";
            const result = runMagickCliSync(argumentValues.args, files);
            if (typeof result.stderr === "string") stderr = result.stderr;
            expect(result.exitCode, stderr).toBe(0);
            expect(stderr).toBe("");
            const output = files.get("/out")!;
            expect(new TextDecoder().decode(output)).toBe(expected);
        });
    }
