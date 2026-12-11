import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI: +endian selects explicit Undefined.

    for (const { coder, big, little } of [
        { coder: "rgb", big: "123456789abc", little: "34127856bc9a" },
        { coder: "gray", big: "4ce1", little: "e14c" },
        { coder: "rgba", big: "123456789abcffff", little: "34127856bc9affff" }
    ]) {
        it.each([
            { options: ["+endian"], expected: big },
            { options: ["-endian", "LSB", "+endian"], expected: big },
            { options: ["-endian", "MSB", "+endian"], expected: big },
            { options: ["-endian", "Undefined"], expected: big },
            { options: ["-endian", "MSB"], expected: big },
            { options: ["-endian", "LSB"], expected: little },
            { options: [], expected: little },
            { options: ["+endian", "-endian", "LSB"], expected: little }
        ])(`sync: writes ${coder}16 with $options`, async ({ options, expected }) => {
            const argv = ["xc:#123456789abc", "-depth", "16", ...options, "-write", `${coder}:/out`, `${coder}:-`];

            const files = new Map<string, Uint8Array>();

            const result = runMagickCliSync(argv, files);
            expect(result.exitCode).toBe(0);
            expect(result.stderr).toBe("");
            const output = Buffer.from("stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : []);
            expect(output.toString("hex")).toBe(expected);
            const written = files.get("/out")!;
            expect(Buffer.from(written).toString("hex")).toBe(expected);
        });
    }
