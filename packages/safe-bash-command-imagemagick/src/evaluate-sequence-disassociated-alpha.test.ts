import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI reference RGBA8 bytes.

it.each([
    { first: false, second: true, operation: "Mean", expected: "974b4488" },
    { first: false, second: true, operation: "Max", expected: "e07660d0" },
    { first: false, second: false, operation: "Mean", expected: "90404088" },
    { first: true, second: false, operation: "Mean", expected: "ff70cfff" },
])(`sync: disassociated alpha first=$first second=$second, $operation`, async ({ first, second, operation, expected }) => {
    const argv = ["(", "xc:#e0206040", ...(first ? ["-alpha", "disassociate"] : []), ")",
        "(", "xc:#406020d0", ...(second ? ["-alpha", "disassociate"] : []), ")",
        "-evaluate-sequence", operation, "-depth", "8", "rgba:-"];

    const files = new Map<string, Uint8Array>();

    const result = runMagickCliSync(argv, files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const bytes = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : new Uint8Array();
    expect(Buffer.from(bytes).toString("hex")).toBe(expected);
});
