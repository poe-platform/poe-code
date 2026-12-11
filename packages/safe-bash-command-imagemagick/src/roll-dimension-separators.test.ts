import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// Native ImageMagick: separators before the first offset leave pixels unchanged.

    it.each([
        { geometry: "1x2,+1+1", expected: "0a141e28323c" },
        { geometry: "1x2/+1+1", expected: "0a141e28323c" },
        { geometry: "1x2:+1+1", expected: "0a141e28323c" },
        { geometry: "1,x2+1+1", expected: "0a141e28323c" },
        { geometry: "1:x2+1+1", expected: "0a141e28323c" },
        { geometry: "1x2+1+1", expected: "3c28321e0a14" },
        { geometry: "+0+0", expected: "0a141e28323c" },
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
