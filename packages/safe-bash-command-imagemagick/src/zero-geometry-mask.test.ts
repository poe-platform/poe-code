import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI preserves the input RGBA bytes in each case.
const rgba = "3060b080a04020e0802050b0c01030607733bb90808020c0";
const cases = [
    { name: "masked zero shear", operations: ["-write-mask", "/mask.pgm", "-shear", "0x0", "+write-mask"] },
    { name: "unmasked zero shear", operations: ["-shear", "0x0"] },
    { name: "cleared mask without an operation", operations: ["-write-mask", "/mask.pgm", "+write-mask"] },
    { name: "masked zero splice", operations: ["-write-mask", "/mask.pgm", "-splice", "0x0+0+0", "+write-mask"] },
    { name: "unmasked zero splice", operations: ["-splice", "0x0+0+0"] },
    { name: "zero shear within a region", operations: ["-region", "2x1+1+0", "-shear", "0x0", "+region"] },
    { name: "zero splice within a region", operations: ["-region", "2x1+1+0", "-splice", "0x0+0+0", "+region"] },
];

    it.each(cases)(`sync: preserves translucent pixels for $name`, async ({ operations }) => {
        const files = new Map<string, Uint8Array>([
            ["/in.pam", new Uint8Array([...new TextEncoder().encode("P7\nWIDTH 3\nHEIGHT 2\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n"), ...Buffer.from(rgba, "hex")])],
            ["/mask.pgm", new Uint8Array([...new TextEncoder().encode("P5\n3 2\n255\n"), 0, 64, 255, 255, 128, 0])],
            ["/out", new TextEncoder().encode("KEEP")],
        ]);

        const argv = ["/in.pam", ...operations, "-depth", "8", "rgba:/out"];

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const output = files.get("/out")!;
        expect(Buffer.from(output).toString("hex")).toBe(rgba);
    });
