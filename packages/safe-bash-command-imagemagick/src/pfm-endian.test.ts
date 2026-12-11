import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2 Q16-HDRI: the inline source defaults to LSB, PNG defaults to MSB.

for (const write of [false, true]) for (const destination of ["PFM:/out", "PFM:-"]) {
    it.each([undefined, "LSB", "MSB", "Undefined"])(`sync, write=${write}, ${destination}: PFM endian %s`, async endian => {
        const args = ["xc:#123456789abc", "-depth", "16", ...(endian ? ["-endian", endian] : []), ...(write ? ["-write", destination, "null:"] : [destination])];
        const files = new Map<string, Uint8Array>();

        const stdout: Uint8Array[] = [];
        const result = runMagickCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const output = Buffer.from(destination === "PFM:-" ? "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : Buffer.concat(stdout) : files.get("/out")!);
        const little = endian === undefined || endian === "LSB";
        const expected = Buffer.concat([Buffer.from(`PF\n1 1\n${little ? "-1.0" : "1.0"}\n`), Buffer.from(little ? "92a0913dadf0ac3e9bbc1a3f" : "3d91a0923eacf0ad3f1abc9b", "hex")]);
        expect(output).toEqual(expected);
    });
}
