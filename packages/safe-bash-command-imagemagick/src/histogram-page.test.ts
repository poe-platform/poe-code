import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

    it.each([{ page: [] }, { page: ["-repage", "9x8+2+3"] }])(`resets histogram pages and preserves the source (sync, $page)`, async ({ page }) => {
        const files = new Map<string, Uint8Array>();

        const run = async (args: string[]) => {
            return runConvertCliSync(args, files);
        };
        const source = ["-size", "3x1", "xc:red", ...page];
        expect(await run([...source, "-format", "%W|%H|%X|%Y|%[page]|%g|%wx%h", "histogram:info:"]))
            .toMatchObject({ exitCode: 0, stderr: "", stdout: "0|0|+0|+0|0x0|0x0+0+0|256x200" });
        expect(await run([...source, "-write", "histogram:/out.miff", "-format", "%g", "info:"]))
            .toMatchObject({ exitCode: 0, stderr: "", stdout: page.length ? "9x8+2+3" : "3x1+0+0" });
        expect(await run(["/out.miff", "-format", "%g", "info:"]))
            .toMatchObject({ exitCode: 0, stderr: "", stdout: "256x200+0+0" });

    });
