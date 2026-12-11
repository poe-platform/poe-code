import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI reference bytes.

for (const operation of ["Mean", "Median", "Max"])
it.each([
    { name: "separate source selections", prefix: [], grouped: true },
    { name: "restored outer settings", prefix: ["-respect-parentheses"], grouped: true },
    { name: "uniform red selection", prefix: [], grouped: false },
])(`sync: ${operation} honors $name`, async ({ prefix, grouped }) => {
    const inputs = grouped
        ? ["(", "xc:#09090990", "-channel", "R", ")", "(", "xc:#33445566", "-channel", "G", ")"]
        : ["xc:#09090990", "xc:#33445566", "-channel", "R"];
    const argv = [...prefix, ...inputs, "-evaluate-sequence", operation, "+channel", "-depth", "8", "rgba:-"];

    const files = new Map<string, Uint8Array>();

    const result = runMagickCliSync(argv, files);
    expect(result.stderr).toBe("");
    expect(result.exitCode).toBe(0);
    const bytes = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : new Uint8Array();
    expect(Buffer.from(bytes).toString("hex")).toBe(grouped
        ? operation === "Mean" ? "05000000" : "09000000"
        : operation === "Mean" ? "1e000000" : "33000000");
});
