import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI makes monochrome pixels opaque.

    for (const format of ["rgba", "png"] as const) {
        it.each([
            { input: ["xc:#20408060"], operations: ["-monochrome"], hex: "000000ff" },
            { input: ["xc:#ff000040", "xc:#00ff0080", "+append"], operations: ["-monochrome"], hex: "000000ffffffffff" },
            { input: ["xc:#ff000040", "xc:#00ff0080", "+append"], operations: ["-type", "Bilevel"], hex: "000000ffffffffff" },
            { input: ["xc:#204080"], operations: ["-monochrome"], hex: "000000ff" },
        ])(`sync: ${format} opacity for $input $operations`, async ({ input, operations, hex }) => {
            const files = new Map<string, Uint8Array>();

            const argv = [...input, ...operations, "-depth", "8", `${format}:/out`];

            const result = runConvertCliSync(argv, files);
            expect(result.stderr).toBe("");
            expect(result.exitCode).toBe(0);
            const output = files.get("/out")!;
            expect(Buffer.from(format === "png" ? decodeImage(output).data : output).toString("hex")).toBe(hex);
        });
    }
