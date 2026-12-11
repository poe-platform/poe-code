import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

    it.each([
        { name: "active page on register reads", operations: ["-write", "mpr:seq", "-delete", "0-1", "-page", "9x8+4+3", "mpr:seq"], expected: "9x8+4+3;9x8+4+3;" },
        { name: "unchanged page on register reads", operations: ["-write", "mpr:seq", "-delete", "0-1", "mpr:seq"], expected: "6x5+3+2;6x5+3+2;" },
        { name: "page without register reads", operations: [], expected: "6x5+3+2;6x5+3+2;" },
        { name: "saved geometry after clearing the page setting", operations: ["-write", "mpr:seq", "-delete", "0-1", "-page", "9x8+4+3", "mpr:seq", "-delete", "0-1", "+page", "mpr:seq"], expected: "6x5+3+2;6x5+3+2;" },
    ])(`uses MPR page geometry: $name, sync`, async ({ operations, expected }) => {
        const files = new Map([["out", new TextEncoder().encode("KEEP")]]);

        const args = ["-page", "4x3+1+1", "xc:red", "-page", "6x5+3+2", "xc:blue", ...operations, "-format", "%g;", "info:out"];

        const result = runConvertCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        expect(result.stdout).toBe("");
        const bytes = files.get("out")!;
        expect(new TextDecoder().decode(bytes)).toBe(expected);
    });
