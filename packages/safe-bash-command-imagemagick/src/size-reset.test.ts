import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

const rows = [
    "(", "xc:#111111", "xc:#222222", "xc:#333333", "+append", ")",
    "(", "xc:#444444", "xc:#555555", "xc:#666666", "+append", ")", "-append"
];

// Native ImageMagick 7.1.2-35 Q16-HDRI dimensions, including explicit-size controls.

    it.each([
        { name: "resets the next canvas", input: ["-size", "3x2", "+size", "xc:#111111"], expected: "1x1" },
        { name: "uses an explicit replacement size", input: ["-size", "3x2", "-size", "1x1", "xc:#111111"], expected: "1x1" },
        { name: "preserves an unreset size", input: ["-size", "3x2", "xc:#111111"], expected: "3x2" },
        { name: "resets nested canvases without resizing existing images", input: ["-size", "3x2", "xc:black", "(", "+size", ...rows, ")"], expected: "3x2;3x2;" },
        { name: "uses an explicit size for nested canvases", input: ["-size", "3x2", "xc:black", "(", "-size", "1x1", ...rows, ")"], expected: "3x2;3x2;" },
        { name: "accepts a new size after resetting", input: ["-size", "3x2", "+size", "-size", "2x4", "xc:#111111"], expected: "2x4" },
        { name: "restores the outer size when respecting parentheses", input: ["-respect-parentheses", "-size", "3x2", "(", "+size", "xc:#111111", ")", "xc:black"], expected: "1x1;3x2;" },
        { name: "retains the reset outside ordinary parentheses", input: ["-size", "3x2", "(", "+size", "xc:#111111", ")", "xc:black"], expected: "1x1;1x1;" },
        { name: "resets comparison canvases", input: ["compare", "-size", "3x2", "+size", "xc:#111111", "xc:#111111"], expected: "1x1" },
        { name: "uses an explicit comparison size", input: ["compare", "-size", "3x2", "-size", "1x1", "xc:#111111", "xc:#111111"], expected: "1x1" },
        { name: "preserves an unreset comparison size", input: ["compare", "-size", "3x2", "xc:#111111", "xc:#111111"], expected: "3x2" }
    ])(`$name (sync)`, async ({ input, expected }) => {
        const files = new Map([["/out", new TextEncoder().encode("KEEP")]]);

        const compare = input[0] === "compare";
        const args = [...input, "-format", expected.includes(";") ? "%wx%h;" : "%wx%h", compare ? "null:" : "info:/out"];

        const result = runMagickCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stdout).toBe(compare ? expected : "");
        expect(result.stderr).toBe(compare ? "0 (0)" : "");
        const output = files.get("/out")!;
        expect(new TextDecoder().decode(output)).toBe(compare ? "KEEP" : expected);
    });
