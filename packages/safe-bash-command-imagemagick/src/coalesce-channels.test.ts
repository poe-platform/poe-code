import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI RGBA8 pixels for the second frame.

for (const operation of [["-coalesce"], ["-layers", "coalesce"]])
    it.each([
        { first: "R", second: "", pixel: "00ffffff" },
        { first: "B", second: "", pixel: "ffffffff" },
        { first: "", second: "", pixel: "0000ffff" },
        { first: "", second: "R", pixel: "0000ffff" },
    ])(`sync ${operation.join(" ")}: coalesce uses the first channel mask ($first/$second)`, async ({ first, second, pixel }) => {
        const argv = ["-respect-parentheses",
            "(", "xc:red", ...(first ? ["-channel", first] : []), ")",
            "(", "xc:blue", ...(second ? ["-channel", second] : []), ")",
            ...operation, "-delete", "0", "-depth", "8", "rgba:-"];

        const files = new Map<string, Uint8Array>();
        const chunks: Uint8Array[] = [];

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const bytes = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : Buffer.concat(chunks);
        expect(Buffer.from(bytes).toString("hex")).toBe(pixel);
    });
