import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

    it.each([
        { expression: "r,g=>b", expected: "204040c0" },
        { expression: "r", expected: "202020c0" },
        { expression: "r=>g", expected: "202080c0" },
        { expression: "b,g=>b", expected: "804040c0" },
        { expression: "g=>b,r", expected: "204020c0" },
        { expression: "r=>g,b,a", expected: "2080c0c0" },
        { expression: "r<=>b,g", expected: "804040c0" },
        { expression: "r=100,b", expected: "804080c0" },
        { expression: "a,g=>b", expected: "c04040c0" },
    ])(`matches native mixed channel expressions in sync: $expression`, async ({ expression, expected }) => {
        // Native ImageMagick: magick 'xc:#204080c0' -channel-fx EXPR -depth 8 rgba:-

        const files = new Map<string, Uint8Array>();
        const argv = ["xc:#204080c0", "-channel-fx", expression, "-depth", "8", "rgba:/out.rgba"];

        const result = runConvertCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const output = files.get("/out.rgba")!;
        expect(Buffer.from(output).toString("hex")).toBe(expected);
    });
