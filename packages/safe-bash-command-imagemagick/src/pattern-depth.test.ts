import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: natural PBM tiles keep depth 1;
// explicitly sized patterns use the build's quantum depth.

    it.each([
        { input: ["pattern:horizontal"], hex: "00ffffff" },
        { input: ["pattern:checkerboard"], hex: ("99".repeat(15) + "66".repeat(15)).repeat(15) + ("66".repeat(15) + "99".repeat(15)).repeat(15) },
        { input: ["-size", "4x3", "pattern:horizontal"], hex: "0000000000000000ffffffffffffffffffffffffffffffff" },
        { input: ["-size", "4x3", "pattern:checkerboard"], hex: "999999999999999999999999999999999999999999999999" },
        { input: ["-size", "4x3", "pattern:horizontal", "-depth", "8"], hex: "00000000ffffffffffffffff" },
        { input: ["pattern:horizontal", "-depth", "8"], hex: "0000000000000000ffffffffffffffffffffffffffffffffffffffffffffffff" }
    ])(`sync: preserves raw pattern depth for $input`, async ({ input, hex }) => {

        const files = new Map<string, Uint8Array>();
        const argv = [...input, "gray:/out"];

        const result = runMagickCliSync(argv, files);
        expect(result.stderr).toBe("");
        expect(result.exitCode).toBe(0);
        const bytes = files.get("/out")!;
        expect(Buffer.from(bytes).toString("hex")).toBe(hex);
    });
