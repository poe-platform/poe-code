import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

for (const geometry of ["3x1+0+0", "+0+0"])
for (const depth of [8, 16]) {
    it(`sync: preserves PGM samples with ${geometry} at depth ${depth}`, async () => {
        const source = Buffer.concat([Buffer.from("P5\n3 1\n65535\n"), Buffer.from("00011234fffe", "hex")]);

        const files = new Map([["/ramp.pgm", source]]);
        const args = ["montage", "-tile", "x1", "-geometry", "1x1+0+0", "-geometry", geometry, "/ramp.pgm", "-depth", String(depth), "pgm:-"];

        const result = runMagickCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const output = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : new Uint8Array();
        expect(Buffer.from(output!)).toEqual(Buffer.concat([
            Buffer.from(`P5\n3 1\n${depth === 16 ? 65535 : 255}\n`),
            Buffer.from(depth === 16 ? "00011234fffe" : "0012ff", "hex")
        ]));
    });
}
