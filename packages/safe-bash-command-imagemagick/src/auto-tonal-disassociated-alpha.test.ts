import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI, complete big-endian 16-bit RGBA output.

    it.each([
        { name: "disassociated auto-gamma", operations: ["-alpha", "Disassociate", "-auto-gamma"], expected: "5fe67fe7dff7ffff5fe67fe79febffff" },
        { name: "disassociated auto-level", operations: ["-alpha", "Disassociate", "-auto-level"], expected: "32e16628ffffffff32e166289970ffff" },
        { name: "disassociated input", operations: ["-alpha", "Disassociate"], expected: "60008000dfffffff600080009fffffff" },
        { name: "active alpha auto-gamma", operations: ["-auto-gamma"], expected: "50625c8f79c5820170e882019108b69b" },
        { name: "active alpha auto-level", operations: ["-auto-level"], expected: "000013b14ec562763b13627689d8ffff" },
    ])(`sync: $name`, async ({ operations, expected }) => {
        const argv = ["xc:#18203840", "xc:#30405080", "+append", ...operations,
            "-depth", "16", "-endian", "MSB", "rgba:/out"];

        const files = new Map<string, Uint8Array>();

        const result = runMagickCliSync(argv, files);
        expect({ ...result }).toMatchObject({ exitCode: 0, stderr: "" });
        const bytes = files.get("/out")!;
        expect(Buffer.from(bytes).toString("hex")).toBe(expected);
    });
