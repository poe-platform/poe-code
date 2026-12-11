import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

    for (const option of ["-sigmoidal-contrast", "+sigmoidal-contrast"]) {
        it.each([
            ["+0x5", "214dbb", "47679d"],
            ["+0x5x40%", "2f66ce", "38568b"],
            ["+0X5", "214dbb", "47679d"],
            ["+0x2e", "0000ff", "787c83"],
            ["0x5", "345caa", "345caa"]
        ])(`sync: ${option} %s matches native strength parsing`, async (geometry, forward, inverse) => {
            // Native ImageMagick 7.1.2-31 Q16-HDRI, identical argv.
            const argv = ["xc:#345caa", option, geometry, "-depth", "8", "rgb:out"];
            const files = new Map<string, Uint8Array>();

            const result = runConvertCliSync(argv, files);
            expect(result.exitCode).toBe(0);
            const output = files.get("out")!;
            expect(Buffer.from(output).toString("hex")).toBe(option === "-sigmoidal-contrast" ? forward : inverse);
        });
    }
