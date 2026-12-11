import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: preserve KEEP on failure, otherwise compare RGBA bytes.

    it.each([
        ["120+75", 1, "4b454550"],
        ["120+75+133", 1, "4b454550"],
        ["120-75", 1, "4b454550"],
        ["120+7e1", 1, "4b454550"],
        ["120%+75+133", 0, "257bd680"],
        ["120%+75%+133%", 0, "257bd680"],
        ["120%+75", 0, "257bd680"],
        ["120+75%", 0, "257bd680"],
        ["120!+75+133", 0, "257bd680"],
        ["120.5+75", 0, "257bd680"],
        ["120+7.5", 0, "257bd680"],
        ["1.2e+2+75", 0, "257bd680"],
        ["120x75+133", 0, "975fce80"],
        ["120%x75+133", 0, "975fce80"],
        ["+120+75+133", 0, "3925d680"],
        ["100", 0, "257bd680"],
        ["120%", 0, "4d95e080"],
    ] as const)(`sync: modulation %s exits %i and preserves native output`, async (value, exitCode, hex) => {
        const original = new TextEncoder().encode("KEEP");
        const files = new Map([["/dest", original]]);

        const argv = ["xc:#257bd680", "-modulate", value, "-depth", "8", "rgba:/dest"];

        const result = runConvertCliSync(argv, files);
        expect(result.exitCode).toBe(exitCode);
        if (exitCode !== 0) expect(result.stderr).toContain("-modulate");
        expect(files.get("/dest")).toEqual(new Uint8Array(Buffer.from(hex, "hex")));
    });
