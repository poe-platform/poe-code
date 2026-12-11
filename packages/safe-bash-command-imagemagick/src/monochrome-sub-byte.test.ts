import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI preserves these distinct grays through normalization.

    for (const operations of [["-monochrome"], ["-type", "Bilevel"], []]) {
        it.each([
            { name: "16-bit colors", input: ["xc:#999999999999", "xc:#99b999b999b9", "+append"], raw: "99999999999999b999b999b9" },
            { name: "evaluated samples", input: ["-size", "1x1", "xc:#999999", "(", "+clone", "-evaluate", "add", "32", ")", "+append"], raw: "99999999999999b999b999b9" },
            { name: "adjacent 8-bit colors", input: ["xc:#999999", "xc:#9a9a9a", "+append"], raw: "9999999999999a9a9a9a9a9a" },
            { name: "dark 8-bit colors", input: ["xc:#303030", "xc:#404040", "+append"], raw: "303030303030404040404040" },
        ])(`sync: ${operations.join(" ") || "input control"} keeps $name distinct`, async ({ input, raw }) => {
            const files = new Map<string, Uint8Array>();

            const argv = [...input, ...operations, "-depth", operations.length ? "8" : "16", "-endian", "MSB", "rgb:/out"];

            const result = runConvertCliSync(argv, files);
            expect(result.stderr).toBe("");
            expect(result.exitCode).toBe(0);
            const output = files.get("/out")!;
            expect(Buffer.from(output).toString("hex")).toBe(operations.length ? "000000ffffff" : raw);
        });
    }
