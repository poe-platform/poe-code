import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: complete 8-bit Meta0 gray output.

    it.each([
        { name: "default filtering", options: ["-thumbnail", "2x1!"], expected: "50b0" },
        { name: "point filtering", options: ["-filter", "point", "-thumbnail", "2x1!"], expected: "40c0" },
        { name: "unchanged dimensions", options: ["-thumbnail", "3x1!"], expected: "4080c0" },
        { name: "no thumbnail", options: [], expected: "4080c0" },
    ])(`sync: thumbnail Meta0 $name`, async ({ options, expected }) => {
        const argv = ["-size", "3x1", "xc:white", "-duplicate", "3", "(", "-size", "1x1",
            "xc:#404040", "xc:#808080", "xc:#c0c0c0", "+append", ")", "-combine", ...options,
            "-channel", "Meta0", "-separate", "+channel", "-depth", "8", "gray:/out"];

        const files = new Map<string, Uint8Array>();

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const bytes = files.get("/out")!;
        expect(Buffer.from(bytes).toString("hex")).toBe(expected);
    });
