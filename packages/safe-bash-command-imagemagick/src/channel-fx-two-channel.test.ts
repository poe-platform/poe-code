import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

    it.each([
        // ImageMagick 7.1.2-35 Q16-HDRI: two selectors preserve blue and alpha.
        { color: "#204080c0", depth: 8, expression: "g,r", expected: "402080c0" },
        { color: "#204080c0", depth: 8, expression: "r,g", expected: "204080c0" },
        { color: "#204080c0", depth: 8, expression: "r", expected: "202020c0" },
        { color: "#204080c0", depth: 8, expression: "g,r,b", expected: "402080c0" },
        { color: "#123456789abcdef0", depth: 16, expression: "g,r", expected: "567812349abcdef0" },
        { color: "#123456789abcdef0", depth: 16, expression: "r,g", expected: "123456789abcdef0" },
        { color: "#123456789abcdef0", depth: 16, expression: "r", expected: "123412341234def0" },
        { color: "#123456789abcdef0", depth: 16, expression: "g,r,b", expected: "567812349abcdef0" },
    ])(`sync: selects $expression at depth $depth`, async ({ color, depth, expression, expected }) => {
        const argv = [`xc:${color}`, "-channel-fx", expression, "-depth", String(depth), "-endian", "MSB", "rgba:-"];

        const files = new Map<string, Uint8Array>();

        const stdout: Uint8Array[] = [];

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const bytes = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : Buffer.concat(stdout);
        expect(Buffer.from(bytes).toString("hex")).toBe(expected);
    });
