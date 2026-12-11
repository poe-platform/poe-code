import { expect, it } from "vitest";
import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI, raw CMYK in MSB order.
const cases = [
    { color: "#405060", depth: 8, expected: "552b009f" },
    { color: "#405060", depth: 16, expected: "55552aab00009f9f" },
    { color: "#405061", depth: 8, expected: "572d009e" },
    { color: "#405061", depth: 16, expected: "57172cde00009e9e" }
];

    for (const explicit of [false, true]) {
        it.each(cases)(`sync, explicit CMYK=${explicit}: rounds $color at depth $depth`, async ({ color, depth, expected }) => {
            const keep = Buffer.from("KEEP");
            const args = [`xc:${color}`, ...(explicit ? ["-colorspace", "CMYK"] : []), "-depth", String(depth), "-endian", "MSB", "cmyk:out.raw"];
            const files = new Map<string, Uint8Array>([["out.raw", keep]]);

            const result = runMagickCliSync(args, files);
            expect(result.exitCode).toBe(0);
            expect(result.stderr).toBe("");
            expect(result.stdout).toBe("");
            expect(Buffer.from(files.get("out.raw")!).toString("hex")).toBe(expected);
        });
    }
