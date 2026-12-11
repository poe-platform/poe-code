import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI, before any GIF encoding.

    it.each([
        { input: ["xc:red", "xc:blue"], operations: ["-layers", "Optimize", "-cycle", "1"], expected: "0000ffff0000" },
        { input: ["xc:red", "xc:blue"], operations: ["-layers", "OptimizeFrame", "-cycle", "1"], expected: "ff00000000ff" },
        { input: ["xc:red", "xc:blue"], operations: [], expected: "ff00000000ff" },
        { input: ["xc:red", "xc:blue"], operations: ["-layers", "Optimize"], info: true, expected: "PseudoClass sRGB |1;PseudoClass sRGB Alpha|1;" },
        { input: ["-size", "300x1", "gradient:black-white", "gradient:red-blue"], operations: ["-layers", "Optimize"], info: true, expected: "PseudoClass sRGB |32;PseudoClass sRGB Alpha|42;" },
        { input: ["-size", "300x1", "gradient:black-white", "gradient:red-blue"], operations: ["+dither", "-layers", "Optimize"], info: true, expected: "PseudoClass sRGB |64;PseudoClass sRGB Alpha|66;" },
        { input: ["xc:red"], operations: ["-layers", "Optimize"], info: true, expected: "PseudoClass sRGB |1;" },
        { input: ["(", "xc:red", "xc:blue", "-layers", "Optimize", ")"], operations: ["-cycle", "1"], expected: "0000ffff0000" },
        { input: ["xc:red", "xc:blue", "xc:lime"], operations: ["-layers", "Optimize", "-cycle", "1"], expected: "00ff00ff00000000ff" },
        { input: ["xc:red", "xc:blue"], operations: ["-layers", "Optimize", "-cycle", "1", "-cycle", "-1"], expected: "ff00000000ff" },
        { input: ["-size", "300x1", "gradient:black-white", "gradient:red-blue"], operations: ["-layers", "OptimizeFrame"], info: true, expected: "DirectClass sRGB |300;DirectClass sRGB |300;" },
    ])(`sync: $input $operations (info=$info)`, async ({ input, operations, info, expected }) => {
        const files = new Map<string, Uint8Array>();

        const argv = [...input, ...operations, ...(info ? ["-format", "%r|%k;", "info:/out"] : ["-depth", "8", "rgb:/out"])];

        let stderr = "";
        const result = runMagickCliSync(argv, files);
        stderr += result.stderr;
        expect(stderr).toBe("");
        expect(result.exitCode).toBe(0);
        const output = files.get("/out")!;
        expect(Buffer.from(output).toString(info ? "utf8" : "hex")).toBe(expected);
    });
