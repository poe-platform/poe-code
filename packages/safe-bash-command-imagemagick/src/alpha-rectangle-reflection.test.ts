import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI: copying pixels clears disassociated
// alpha's separate-channel trait, even for identity geometry.
const operators = [
    ["-splice", "0x0"], ["-chop", "0x0"], ["-roll", "+0+0"],
    ["-flip"], ["-flop"], ["-transpose"], ["-transverse"]
];

    it.each([
        ...operators.map(operator => ({ operator, alpha: "Disassociate", expected: 0 })),
        ...operators.map(operator => ({ operator, alpha: "On", expected: 0x60 })),
        ...operators.map(operator => ({ operator, alpha: "Discrete", expected: 0x60 })),
        { operator: [], alpha: "Disassociate", expected: 0x60 },
        { operator: ["-swirl", "0"], alpha: "Disassociate", expected: 0 }
    ])(`sync: alpha $alpha through $operator`, async ({ operator, alpha, expected }) => {
        const argv = ["xc:#80402060", "-alpha", alpha, ...operator,
            "-channel", "A", "-separate", "+channel", "-depth", "8", "gray:out"];
        const keep = new TextEncoder().encode("KEEP");

        const files = new Map([["out", keep]]);

        const stderr = "";
        const result = runConvertCliSync(argv, files);
        expect(result.exitCode, stderr).toBe(0);
        expect(result.stderr).toBe("");
        expect([...(files.get("out")!)]).toEqual([expected]);
    });
