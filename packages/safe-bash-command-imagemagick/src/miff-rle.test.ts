import { spawnSync } from "node:child_process";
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
            if (spawnSync("magick", ["-version"]).status === 0) {
                const identified = spawnSync("magick", ["identify", "-format", "%C", "miff:-"], { input: bytes });
                expect(identified.status).toBe(0);
                expect(identified.stdout.toString()).toBe("RLE");
                const decoded = spawnSync("magick", ["miff:-", "-depth", "8", "rgba:-"], { input: bytes });
                expect(decoded.status).toBe(0);
                expect([...decoded.stdout]).toEqual([18, 52, 86, 128, 171, 205, 239, 0]);
            }
        });
    }
