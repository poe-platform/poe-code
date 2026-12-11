import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

    it.each([
        { fill: "#aaab567889ab", draw: "point 1,0", expected: "2345567889abffffaaab567889abffff" },
        { fill: "red", draw: "point 1,0", expected: "2345567889abffffffff00000000ffff" },
        { fill: "#aaab567889ab", draw: "rectangle 1,0 1,0", expected: "2345567889abffffaaab567889abffff" },
        { fill: "#aaab567889ab", draw: "", expected: "2345567889abffff2345567889abffff" },
        { fill: "none", draw: "point 1,0", expected: "2345567889abffff2345567889abffff" },
    ])(`sync: preserves 16-bit samples with $fill and '$draw'`, async ({ fill, draw, expected }) => {

        const files = new Map<string, Uint8Array>();
        const argv = ["-size", "2x1", "xc:#2345567889ab", "-fill", fill,
            ...(draw ? ["-draw", draw] : []), "-depth", "16", "-endian", "MSB", "rgba:out.rgba"];

        const stderr = "";
        const result = runConvertCliSync(argv, files);
        expect(result.exitCode, JSON.stringify(result) + stderr).toBe(0);
        const output = files.get("out.rgba")!;
        expect(Buffer.from(output).toString("hex")).toBe(expected);
    });
