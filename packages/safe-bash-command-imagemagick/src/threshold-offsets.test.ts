import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

// Native ImageMagick Q16-HDRI outputs for xc:#446d9c80.

    for (const format of ["rgba", "PNG32"]) {
        it.each([
            ["-black-threshold", "20x40+60+80%", false, "446d0000"],
            ["-black-threshold", "20%,40%,60%,80%", false, "446d0000"],
            ["-white-threshold", "20x40+60+80%", false, "ffff9c80"],
            ["-white-threshold", "20%,40%,60%,80%", false, "ffff9c80"],
            ["-black-threshold", "20x40+60+10%", true, "446d9c80"],
            ["-black-threshold", "20%,40%,60%,10%", true, "446d9c80"],
            ["-white-threshold", "35%", false, "ffffff80"],
        ] as const)(`sync ${format}: %s %s RGBA=%s`, async (operator, threshold, selected, expected) => {

            const files = new Map<string, Uint8Array>();
            const argv = ["xc:#446d9c80", ...(selected ? ["-channel", "RGBA"] : []), operator, threshold,
                "+channel", "-depth", "8", `${format}:/out`];

            const result = runConvertCliSync(argv, files);
            expect(result.exitCode).toBe(0);
            expect(result.stderr).toBe("");
            const output = files.get("/out")!;
            expect(Buffer.from(format === "rgba" ? output : decodeImage(output).data).toString("hex")).toBe(expected);
        });
    }
