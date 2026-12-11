import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI preserves unselected working samples.

    for (const input of ["evaluated", "explicit"] as const) {
        it.each([
            { operation: ["-auto-threshold", "OTSU"], expected: "99999999ffff99b999b9ffff" },
            { operation: ["-auto-threshold", "Triangle"], expected: "99999999ffff99b999b9ffff" },
            { operation: ["-auto-threshold", "Kapur"], expected: "99999999ffff99b999b9ffff" },
            { operation: ["-threshold", "39337"], expected: "99999999000099b999b9ffff" },
            { operation: [], expected: "99999999999999b999b999b9" },
        ])(`sync: ${input} samples with $operation`, async ({ operation, expected }) => {
            const files = new Map<string, Uint8Array>();

            const argv = [
                ...(input === "evaluated" ? ["-size", "1x1", "xc:#999999", "(", "+clone", "-evaluate", "add", "32", ")"]
                    : ["xc:#999999999999", "xc:#99b999b999b9"]),
                "+append", "-channel", "B", ...operation, "-depth", "16", "-endian", "MSB", "rgb:/out",
            ];

            let stderr = "";
            const result = runConvertCliSync(argv, files);
            if (typeof result.stderr === "string") stderr = result.stderr;
            expect(result.exitCode, stderr).toBe(0);
            expect(stderr).toBe("");
            const output = files.get("/out")!;
            expect(Buffer.from(output).toString("hex")).toBe(expected);
        });
    }
