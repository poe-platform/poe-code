import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI reference bytes for the fifth channel.

    it.each([
        { name: "unmodified Meta0", operations: [], expected: "2080c0" },
        { name: "default selection", operations: ["-emboss", "1x1"], expected: "00ffff" },
        { name: "explicit Default", operations: ["-channel", "Default", "-emboss", "1x1"], expected: "00ffff" },
        { name: "explicit Meta0", operations: ["-channel", "Meta0", "-emboss", "1x1"], expected: "0080ff" },
        { name: "red preserves Meta0", operations: ["-channel", "R", "-emboss", "1x1"], expected: "2080c0" },
        { name: "reset selection", operations: ["-channel", "R", "+channel", "-emboss", "1x1"], expected: "00ffff" },
    ])(`sync: emboss $name`, async ({ operations, expected }) => {
        const argv = ["-size", "3x1", "xc:#404040", "-duplicate", "3", "(", "+size",
            "xc:#202020", "xc:#808080", "xc:#c0c0c0", "+append", ")", "-combine",
            ...operations, "+channel", "-channel", "Meta0", "-separate", "+channel", "-depth", "8",
            "gray:/out"];

        const files = new Map<string, Uint8Array>();

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const hex = Buffer.from(files.get("/out")!).toString("hex");
        expect(hex).toBe(expected);
    });
