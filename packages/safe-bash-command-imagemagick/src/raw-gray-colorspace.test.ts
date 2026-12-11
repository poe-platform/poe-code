import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Complete big-endian output from ImageMagick 7.1.2-35 Q16-HDRI.
const cases = [
    { space: "LinearGray", extract: false, hex: "8080" },
    { space: "RGB", extract: false, hex: "8080" },
    { space: "RGB", extract: true, hex: "89bebc94e1e1" },
    { space: "YUV", extract: true, hex: "53e88058acc9" },
    { space: "Lab", extract: true, hex: "762277dfa200" }
];

    for (const explicit of [false, true]) {
        for (const destination of ["stdout", "file", "write"] as const) {
            it.each(cases)(`sync ${destination}: $space extract=$extract, explicit Gray=${explicit}`, async ({ space, extract, hex }) => {
                const input = extract ? ["xc:#8020c040", "xc:#20e05080", "xc:#d03070c0", "+append"] : ["xc:#808080"];
                const output = `gray:${destination === "stdout" ? "-" : "/out.gray"}`;
                const argv = [...input, "-colorspace", space, ...(extract ? ["-alpha", "extract"] : []),
                    ...(explicit ? ["-colorspace", "Gray"] : []), "-depth", "16", "-endian", "MSB",
                    ...(destination === "write" ? ["-write", output, "null:"] : [output])];

                const files = new Map<string, Uint8Array>();

                const result = runMagickCliSync(argv, files);
                expect(result.exitCode).toBe(0);
                expect(result.stderr).toBe("");
                const bytes = destination === "stdout"
                    ? "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : new Uint8Array()
                    : files.get("/out.gray")!;
                expect(Buffer.from(bytes).toString("hex")).toBe(hex);
            });
        }
    }
