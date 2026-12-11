import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

    it.each([
        { page: "7x0+0+0", deskew: true, expected: "5x5|12x0-1-1" },
        { page: "0x8+0+0", deskew: true, expected: "5x5|0x13-1-1" },
        { page: "0x0+0+0", deskew: true, expected: "5x5|0x0-1-1" },
        { page: "7x8+0+0", deskew: true, expected: "5x5|12x13-1-1" },
        { page: "7x0+0+0", deskew: false, expected: "3x3|7x0+0+0" },
    ])(`preserves native page geometry $page with deskew=$deskew (sync)`, async ({ page, deskew, expected }) => {

        const args = ["-size", "3x3", "gradient:#334411-#77aaee", "-repage", page,
            ...(deskew ? ["-deskew", "0%"] : []), "-format", "%wx%h|%g", "info:"];
        let stdout = "", stderr = "";
        {
            const result = runConvertCliSync(args, new Map());
            expect(result.exitCode).toBe(0);
            stdout = result.stdout;
            stderr = result.stderr;
        }
        expect(stderr).toBe("");
        expect(stdout).toBe(expected);
    });
