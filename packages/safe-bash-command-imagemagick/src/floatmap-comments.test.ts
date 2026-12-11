import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: comments include their terminating newline.
for (const format of ["pfm", "phm"] as const) for (const comment of [false, true]) {

it(`reads ${format} comments through sync, comment=${comment}`, async () => {
        const bytes = Buffer.concat([
            Buffer.from(`${format === "pfm" ? "Pf" : "Ph"}\n${comment ? "#my note\n" : ""}2 1\n1.0\n`),
            Buffer.from(format === "pfm" ? "3e0000003f000000" : "30003800", "hex")
        ]);
        const path = `/in.${format}`;

        const args = [path, "-format", "%wx%h:%c;", "info:"];
        const files = new Map([[path, bytes]]);

        const result = runMagickCliSync(args, files);
        expect(result.stderr).toBe("");
        expect(result.exitCode).toBe(0);
        expect(result.stdout).toBe(`2x1:${comment ? "my note\n" : ""};`);
    });

}
