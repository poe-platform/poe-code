import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: despeckle discards disassociated alpha,
// but preserves RGB smoothing and ordinary active-alpha smoothing.

    it.each([
        { operations: ["-alpha", "disassociate"], channels: true, expected: "DirectClass sRGB |srgb  4.0" },
        { operations: ["-alpha", "disassociate", "-despeckle"], channels: true, expected: "DirectClass sRGB |srgb  3.0" },
        { operations: ["-alpha", "disassociate", "-despeckle"], channels: false, expected: "589bdf00" },
        { operations: ["-alpha", "disassociate"], channels: false, expected: "68abef80" },
        { operations: ["-despeckle"], channels: false, expected: "24466870" },
    ])(`sync: $operations (channels=$channels)`, async ({ operations, channels, expected }) => {
        const argv = ["xc:#34567880", ...operations, ...(channels
            ? ["-format", "%r|%[channels]", "info:"]
            : ["-alpha", "activate", "-depth", "8", "rgba:/out"])];

        const files = new Map<string, Uint8Array>();

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        if (channels) expect(result.stdout).toBe(expected);
        else {
            const output = files.get("/out")!;
            expect(Buffer.from(output).toString("hex")).toBe(expected);
        }
    });
