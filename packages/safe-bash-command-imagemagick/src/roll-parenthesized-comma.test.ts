import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI: a comma ends the offsets, even inside parentheses.

    it.each([
        { geometry: "(+1,+1)", expected: "1e0a143c2832" },
        { geometry: "( +1 , +1 )", expected: "1e0a143c2832" },
        { geometry: "+1,+1", expected: "1e0a143c2832" },
        { geometry: "+1+0", expected: "1e0a143c2832" },
        { geometry: "(+1+1)", expected: "3c28321e0a14" },
    ])(`preserves native roll pixels for $geometry, sync`, async ({ geometry, expected }) => {
        const input = Uint8Array.from([10, 20, 30, 40, 50, 60]);
        const files = new Map([["in.bin", input]]);

        const args = ["-size", "3x2", "-depth", "8", "gray:in.bin", "-roll", geometry, "-depth", "8", "gray:out"];

        const result = runConvertCliSync(args, files);
        expect(result.stderr).toBe("");
        expect(result.exitCode).toBe(0);
        const output = files.get("out")!;
        expect(Buffer.from(output).toString("hex")).toBe(expected);
    });
