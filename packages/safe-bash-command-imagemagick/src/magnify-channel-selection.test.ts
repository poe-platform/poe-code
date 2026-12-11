import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI RGB8 stdout references.
const cases = [
    { name: "red magnification", operations: ["-channel", "R", "-magnify", "+channel"], expected: "f00000f00000200000200000f00000f00000200000200000" },
    { name: "default magnification", operations: ["-magnify"], expected: "f0c814f0c814204090204090f0c814f0c814204090204090" },
    { name: "red sampling", operations: ["-channel", "R", "-sample", "200%", "+channel"], expected: "f0c814f0c814204090204090f0c814f0c814204090204090" },
];

it.each(cases)(`sync: $name matches native stdout`, async ({ operations, expected }) => {
    const argv = ["xc:#f0c814", "xc:#204090", "+append", ...operations, "-depth", "8", "rgb:-"];

    const files = new Map<string, Uint8Array>();
    const chunks: Uint8Array[] = [];

    const result = runMagickCliSync(argv, files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const bytes = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : Buffer.concat(chunks);
    expect(Buffer.from(bytes).toString("hex")).toBe(expected);
});
