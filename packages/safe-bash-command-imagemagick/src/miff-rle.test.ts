import { decodeImage } from "@poe-code/image-ast";
import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

    for (const write of [false, true]) {
        it(`writes RLE MIFF with transparent colors in sync, write=${write}`, async () => {
            const files = new Map<string, Uint8Array>();

            const args = ["xc:#12345680", "xc:#abcdef00", "+append", "-depth", "8", "-compress", "RLE", ...(write ? ["-write", "out.miff", "+compress", "plain.miff"] : ["out.miff"])];
            const result = runMagickCliSync(args, files);
            expect(result.exitCode).toBe(0);
            const bytes = files.get("out.miff")!;
            const end = bytes.indexOf(26);
            expect(new TextDecoder().decode(bytes.subarray(0, end))).toContain("compression=RLE");
            expect([...bytes.subarray(end + 1)]).toEqual([18, 52, 86, 128, 0, 171, 205, 239, 0, 0]);
            if (write) {
                const plain = files.get("plain.miff")!;
                expect(new TextDecoder().decode(plain)).toContain("compression=None");
            }
            expect(Array.from(decodeImage(bytes).data)).toEqual([18, 52, 86, 128, 171, 205, 239, 0]);
        });
    }
