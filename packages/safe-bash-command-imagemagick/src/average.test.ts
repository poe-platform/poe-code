import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

    it.each([
        { input: ["-average", "xc:#2060b080"], expected: [75, 69, 69, 80], exitCode: 1 },
        { input: ["xc:red", "+delete", "-average", "xc:#2060b080"], expected: [75, 69, 69, 80], exitCode: 1 },
        { input: ["xc:red", "(", "-average", "xc:#2060b080", ")"], expected: [75, 69, 69, 80], exitCode: 1 },
        { input: ["(", "xc:#ef7f4359", ")", "(", "xc:#9c5a27e1", ")", "-average"], expected: [198, 109, 53, 157], exitCode: 0 },
    ])(`preserves the destination or writes a valid average via sync: $input`, async ({ input, expected, exitCode }) => {
        const args = [...input, "-depth", "8", "rgba:out"];
        const files = new Map([["out", new TextEncoder().encode("KEEP")]]);

        const result = runMagickCliSync(args, files);
        expect.soft(result.exitCode).toBe(exitCode);
        const output = files.get("out")!;
        expect(Array.from(output)).toEqual(expected);
    });

    it.each([["-average"], ["-evaluate-sequence", "Mean"]])(`averages the sequence via sync: %s`, async (...operator) => {
        const args = ["-size", "2x2", "xc:red", "-size", "2x2", "xc:blue", ...operator, "-format", "%wx%h %[pixel:p{0,0}]\\n", "info:"];

        let stdout = "", stderr = "";
        let exitCode: number;
        {
            const result = runMagickCliSync(args, new Map());
            ({ exitCode, stdout, stderr } = result);
        }
        expect(exitCode).toBe(0);
        expect(stdout).toBe("2x2 srgb(50%,0%,50%)\n");
        if (operator[0] === "-average") expect(stderr).toContain('option has been replaced \'-average\', use "-evaluate-sequence Mean"');
        else expect(stderr).toBe("");
    });
