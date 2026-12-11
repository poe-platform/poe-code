import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI: decoration expands only complete pages.

    it.each([
        { page: "7x0+0+0", decorated: "7x0+0+0", shaved: "1x1+0+0" },
        { page: "0x8+0+0", decorated: "0x8+0+0", shaved: "1x1+0+0" },
        { page: "7x8+0+0", decorated: "9x10+0+0", shaved: "5x6+0+0" },
        { page: "0x0+0+0", decorated: "0x0+0+0", shaved: "1x1+0+0" },
    ])(`sync: preserves partial pages through decoration and resets them through shave ($page)`, async ({ page, decorated, shaved }) => {
        for (const { options, expected } of [
            { options: [], expected: `3x3|${page}` },
            { options: ["-border", "1"], expected: `5x5|${decorated}` },
            { options: ["-frame", "1x1"], expected: `5x5|${decorated}` },
            { options: ["-shave", "1x1"], expected: `1x1|${shaved}` },
        ]) {

            const files = new Map<string, Uint8Array>();
            const argv = ["-size", "3x3", "gradient:#334411-#77aaee", "-repage", page,
                ...options, "-format", "%wx%h|%g", "info:"];

            const result = runMagickCliSync(argv, files);
            expect({ ...result, stdout: result.stdout,
                stderr: result.stderr }, argv.join(" "))
                .toEqual({ exitCode: 0, stdout: expected, stderr: "" });
        }
    });
