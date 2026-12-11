import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI preserves these translucent PAM pixels.
const pixels = "3060b080a04020e0802050b0c01030607733bb90808020c0";

    it.each([
        ["-region", "2x1+1+0", "-shear", "0x0", "+region"],
        ["-shear", "0x0"],
        ["-region", "2x1+1+0", "+region"],
        ["-region", "2x1+1+0", "-splice", "0x0+0+0", "+region"],
        ["-splice", "0x0+0+0"],
    ].map(operations => ({ operations })))(`sync: preserves pixels for $operations`, async ({ operations }) => {
        const files = new Map<string, Uint8Array>([
            ["/in.pam", Buffer.concat([Buffer.from("P7\nWIDTH 3\nHEIGHT 2\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n"), Buffer.from(pixels, "hex")])],
            ["/out", Buffer.from("KEEP")],
        ]);

        const argv = ["/in.pam", ...operations, "-depth", "8", "rgba:/out"];

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const output = files.get("/out")!;
        expect(Buffer.from(output).toString("hex")).toBe(pixels);
    });
