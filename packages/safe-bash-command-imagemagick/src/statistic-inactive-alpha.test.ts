import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI, big-endian 16-bit raw output.

    it.each([
        { name: "deactivated mean", operators: ["-alpha", "deactivate", "-statistic", "Mean", "3x1", "-alpha", "extract"], format: "gray", expected: "40408080c0c0" },
        { name: "deactivated gradient", operators: ["-alpha", "deactivate", "-statistic", "Gradient", "3x1", "-alpha", "extract"], format: "gray", expected: "40408080c0c0" },
        { name: "deactivated without statistic", operators: ["-alpha", "deactivate", "-alpha", "extract"], format: "gray", expected: "40408080c0c0" },
        { name: "active mean", operators: ["-statistic", "Mean", "3x1", "-alpha", "extract"], format: "gray", expected: "55ab8080ab55" },
        { name: "deactivated RGBA output", operators: ["-alpha", "deactivate", "-statistic", "Mean", "3x1"], format: "rgba", expected: "606060609b45ffff7b2565bb8080ffff95eb6b1565bbffff" },
    ])(`sync: $name`, async ({ operators, format, expected }) => {
        const argv = ["xc:#8020c040", "xc:#20e05080", "xc:#d03070c0", "+append", ...operators,
            "-depth", "16", "-endian", "MSB", `${format}:${"/out"}`];

        const files = new Map<string, Uint8Array>();

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const bytes = files.get("/out")!;
        expect(Buffer.from(bytes).toString("hex")).toBe(expected);
    });
