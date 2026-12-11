import { expect, it } from "vitest";

import { runIdentifyCliSync, runConvertCliSync } from "./index.js";

// ImageMagick: magick -size 2x3 xc:blue xc:green gif:-
const gif = new Uint8Array(Buffer.from("R0lGODlhAgADAPAAAAAA/wAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQAAAAAACwAAAAAAgADAAACAoRfACH5BAAAAAAALAAAAAACAAMAgACAAAAAAAIChF8AOw==", "base64"));

for (const [format, operands, expected] of [
    ["gif", ["movie.gif[1]"], "1/1|1/1;"],
    ["gif", ["movie.gif"], "0/2|0/2;1/2|1/2;"],
    ["gif", ["movie.gif[1,0,1]"], "1/3|1/3;0/3|0/3;1/3|1/3;"],
    ["tiff", ["movie.tiff[1]"], "1/1|1/1;"],
    ["tiff", ["movie.tiff"], "0/2|0/2;1/2|1/2;"],
    ["tiff", ["movie.tiff", "movie.tiff[1]"], "0/2|0/2;1/2|1/2;1/1|1/1;"],
] as const) {
    it(`reports selected list length and original scene (sync, ${operands.join(" ")})`, async () => {
        const files = new Map([["movie.gif", gif]]);
        if (format === "tiff") {
            expect(runConvertCliSync(["-size", "2x3", "xc:blue", "xc:green", "movie.tiff"], files).exitCode).toBe(0);
        }

        const args = ["-format", "%[scene]/%[scenes]|%s/%n;", ...operands];

        const result = runIdentifyCliSync(args, files);
        expect(result).toMatchObject({ exitCode: 0, stdout: expected, stderr: "" });
    });
}
