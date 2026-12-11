import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

    it.each([
        { space: "HSL", expression: "r=>g", expected: "1f4081c0" },
        { space: "Lab", expression: "r=>g", expected: "00829ec0" },
        { space: "HSL", expression: "|r=>g", expected: "1f4081c0" },
        { space: "Lab", expression: "|r=>g", expected: "00829ec0" },
        { space: "HSL", expression: "r=>r", expected: "204080c0" },
        { space: "Lab", expression: "r=>r", expected: "204080c0" },
        { space: "HSL", expression: "", expected: "204080c0" },
        { space: "Lab", expression: "", expected: "204080c0" },
    ])(`assigns working colorspace channels in sync: $space $expression`, async ({ space, expression, expected }) => {
        // Native ImageMagick 7.1.2-35 Q16-HDRI reference outputs.

        const files = new Map<string, Uint8Array>();
        const argv = ["xc:#204080c0", "-colorspace", space, ...(expression.startsWith("|") ? ["-clone", "0"] : []), ...(expression ? ["-channel-fx", expression] : []), "-colorspace", "sRGB", "-depth", "8", "rgba:/out.rgba"];

        const stderr = "";
        const result = runMagickCliSync(argv, files);
        expect(result.exitCode, stderr).toBe(0);
        expect(result.stderr).toBe("");
        const output = files.get("/out.rgba")!;
        expect(Buffer.from(output).toString("hex")).toBe(expected);
    });
