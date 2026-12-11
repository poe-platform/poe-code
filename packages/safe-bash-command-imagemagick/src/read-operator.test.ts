import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

    it.each([
        { name: "empty list", args: ["-read", "xc:red"], expected: "ff0000" },
        { name: "grouped read", args: ["xc:red", "(", "-read", "xc:blue", "-negate", ")"], expected: "ff0000ffff00" },
        { name: "implicit grouped control", args: ["xc:red", "(", "xc:blue", "-negate", ")"], expected: "ff0000ffff00" },
        { name: "dash-prefixed filename", args: ["xc:red", "-write", "ppm:-sample", "+delete", "-read", "-sample"], expected: "ff0000" },
        { name: "missing input", args: ["-read", "missing.ppm"], error: "unable to open", code: 1 },
        { name: "plus read stays unrecognized", args: ["xc:red", "+read", "xc:blue"], error: "unrecognized option '+read'", code: 11 },
        { name: "missing operand", args: ["xc:red", "-read"], error: "missing argument", code: 1 },
    ])(`sync: $name`, async ({ args, expected, error, code }) => {

        const files = new Map<string, Uint8Array>();

        const argv = ["-depth", "8", ...args, "rgb:-"];

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(code ?? 0);
        const diagnostics = result.stderr;
        if (error) { expect(diagnostics).toContain(error); return; }
        expect(diagnostics).toBe("");
        const output = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? Buffer.from(result.stdoutBytes) : Buffer.alloc(0);
        expect(output.toString("hex")).toBe(expected);
    });
