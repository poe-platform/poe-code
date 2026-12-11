import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

    for (const placement of ["before", "after"] as const) {
        it.each([
            { endian: "M-S-B", expected: "123456789abc" },
            { endian: "M_S_B", expected: "123456789abc" },
            { endian: " MSB ", expected: "123456789abc" },
            { endian: "mSb", expected: "123456789abc" },
            { endian: "L-S-B", expected: "34127856bc9a" },
            { endian: "L_S_B", expected: "34127856bc9a" },
            { endian: "\tLSB\n", expected: "34127856bc9a" },
            { endian: "U_n-deFiNed", expected: "123456789abc" },
            { endian: " Undefined ", expected: "123456789abc" },
            { endian: "what", expected: "", exitCode: 1 },
            { endian: "", expected: "", exitCode: 1 },
            { endian: "M SB", expected: "", exitCode: 1 }
        ])(`sync: endian $endian ${placement} input`, async ({ endian, expected, exitCode = 0 }) => {
            const options = ["-set", "option:bo", "MSB", "-endian", endian];
            const input = ["xc:#123456789abc"];
            const argv = [...(placement === "before" ? [...options, ...input] : [...input, ...options]), "-depth", "16", "rgb:-"];

            const files = new Map<string, Uint8Array>();

            const result = runMagickCliSync(argv, files);
            expect(result.exitCode, result.stderr).toBe(exitCode);
            expect(Buffer.from(result.stdoutBytes ?? []).toString("hex")).toBe(expected);
            if (exitCode === 0) expect(result.stderr).toBe("");
            else expect(result.stderr).toContain("unrecognized endian type");
        });
    }
