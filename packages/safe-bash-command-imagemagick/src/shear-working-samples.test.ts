import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI restores these bytes for every round trip below.
const pixels = Buffer.from("3060b080a04020e0802050b0c01030607733bb90808020c0", "hex");
const input = Buffer.concat([Buffer.from("P7\nWIDTH 3\nHEIGHT 2\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n"), pixels]);

    it.each([
        ["-evaluate", "Multiply", "3", "-shear", "0x0", "-evaluate", "Divide", "3"],
        ["-evaluate", "Divide", "7", "-shear", "0x0", "-evaluate", "Multiply", "7"],
        ["-shear", "0x0"],
        ["-evaluate", "Multiply", "3", "-evaluate", "Divide", "3"],
        ["-evaluate", "Divide", "7", "-evaluate", "Multiply", "7"]
    ].map(operations => ({ operations })))(`preserves working samples: $operations (sync)`, async ({ operations }) => {
        const args = ["/in.pam", ...operations, "-depth", "8", "rgba:/out"];
        const keep = new TextEncoder().encode("KEEP");
        {
            const files = new Map<string, Uint8Array>([["/in.pam", input], ["/out", keep]]);
            const result = runConvertCliSync(args, files);
            expect(result.exitCode, result.stderr).toBe(0);
            expect(Buffer.from(files.get("/out")!)).toEqual(pixels);
        }
    });
