import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 rejects these without replacing the destination.

    it.each([
        ...["-splice", "-chop", "-shave"].flatMap(operation =>
            ["()", "e", "E", "bad"].map(geometry => ({ operation, geometry, expected: "KEEP" }))),
        { operation: "-splice", geometry: "(2)", expected: "5x4" },
        // Modifiers alone still constitute geometry, even without dimensions.
        { operation: "-splice", geometry: "%", expected: "6x4" },
    ])(`validates $operation $geometry before writing (sync)`, async ({ operation, geometry, expected }) => {
        const original = new TextEncoder().encode("KEEP");

        const files = new Map([["/out", original]]);
        const argv = ["-size", "3x2", "xc:red", operation, geometry, "-format", "%wx%h", "info:/out"];

        const result = runMagickCliSync(argv, files);
        const output = files.get("/out")!;
        const diagnostic = result.stderr;
        expect(new TextDecoder().decode(output)).toBe(expected);
        expect(result.exitCode).toBe(expected === "KEEP" ? 1 : 0);
        if (expected === "KEEP") expect(diagnostic).toContain(`invalid argument for option '${operation}'`);
        else expect(diagnostic).toBe("");
    });
