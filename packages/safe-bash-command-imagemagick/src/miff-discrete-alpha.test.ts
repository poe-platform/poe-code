import { expect, it } from "vitest";

import { decodeImage } from "@poe-code/image-ast/portable";
import { runMagickCliSync } from "./index.js";

const pixels = Buffer.from("0a1e46000a2846806e5082ff", "hex");
const input = Buffer.concat([Buffer.from("P7\nWIDTH 3\nHEIGHT 1\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n"), pixels]);

    for (const unique of [false, true]) {
        it.each([[], ["-alpha", "discrete"], ["-alpha", "discrete", "-alpha", "activate"], ["-alpha", "deactivate"]].map(operations => ({ operations })))(`sync: MIFF stores alpha samples, unique=${unique}, operations=$operations`, async ({ operations }) => {
            const files = new Map([["in.pam", input]]);

            const argv = ["in.pam", ...operations, ...(unique ? ["-unique-colors"] : []), "-write", "mid.miff", "out.miff"];
            const result = runMagickCliSync(argv, files);
            expect(result.exitCode, JSON.stringify(result)).toBe(0);
            const expected = operations.includes("deactivate") ? pixels.map((value, index) => index % 4 === 3 ? 255 : value) : pixels;
            for (const name of ["mid.miff", "out.miff"]) {
                const bytes = files.get(name)!;
                expect(Buffer.from(decodeImage(bytes).data)).toEqual(expected);

            }
        });
    }
