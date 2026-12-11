import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

    it.each([
        { operations: [], expected: "one;two;" },
        { operations: ["-write", "mpr:seq", "-delete", "0-1", "mpr:seq"], expected: "two;two;" },
        { operations: ["-write", "mpr:seq", "-delete", "0-1", "-label", "three", "mpr:seq"], expected: "three;three;" },
    ])(`applies the active label to MPR reads (sync): $expected`, async ({ operations, expected }) => {

        const original = new TextEncoder().encode("KEEP");
        const files = new Map([["out", original]]);

        const args = ["-label", "one", "xc:red", "-label", "two", "xc:blue", ...operations, "-format", "%l;", "info:out"];

        const result = runConvertCliSync(args, files);
        expect({ ...result }).toMatchObject({ exitCode: 0, stderr: "" });
        const output = files.get("out")!;
        expect(new TextDecoder().decode(output)).toBe(expected);
    });
