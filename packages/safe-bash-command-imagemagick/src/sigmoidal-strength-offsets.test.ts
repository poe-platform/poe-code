import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

    for (const option of ["-sigmoidal-contrast", "+sigmoidal-contrast"]) {
        it.each(["5+30+2", "5+30", "5-30-2", "+30+2", "5%+30", "5!+30", "5+30%", "5+30!"])(`sync: ${option} rejects %s without changing output`, async geometry => {
            const original = new TextEncoder().encode("KEEP");
            const files = new Map([["out", original]]);

            const argv = ["xc:#345caa", option, geometry, "-depth", "8", "rgb:out"];

            const result = runConvertCliSync(argv, files);
            expect(result.exitCode).toBe(1);
            expect(result.stderr).toContain(`invalid argument for option '${option}'`);
            expect(result.stdout).toBe("");
            expect(files.get("out")).toEqual(original);
        });

        it.each([
            ["5x40+30+2", "79b9f1", "152651"],
            ["5x40%+30+2", "2f66ce", "38568b"],
            ["5", "214dbb", "47679d"],
            ["+5", "214dbb", "47679d"],
            ["5e+0", "214dbb", "47679d"]
        ])(`sync: ${option} preserves valid geometry %s`, async (geometry, forward, inverse) => {
            // Native ImageMagick 7.1.2-35 Q16-HDRI with this color and depth.
            const argv = ["xc:#345caa", option, geometry, "-depth", "8", "rgb:out"];
            const files = new Map<string, Uint8Array>();

            const result = runConvertCliSync(argv, files);
            expect(result.exitCode).toBe(0);
            const output = files.get("out")!;
            expect(Buffer.from(output).toString("hex")).toBe(option === "-sigmoidal-contrast" ? forward : inverse);
        });
    }
