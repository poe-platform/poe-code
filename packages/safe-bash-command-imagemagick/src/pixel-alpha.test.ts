import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI: pixel text retains defined alpha,
// including opaque samples and channels disabled by Deactivate or Discrete.

    it.each([
        { color: "#80502080", alpha: "Opaque", expected: "srgba(128,80,32,1)" },
        { color: "#80502080", alpha: "Deactivate", expected: "srgba(128,80,32,0.501961)" },
        { color: "#80502080", alpha: "Discrete", expected: "srgba(128,80,32,0.501961)" },
        { color: "#abcdef", alpha: "On", expected: "srgba(171,205,239,1)" },
        { color: "#80502080", alpha: "Off", expected: "srgb(128,80,32)" },
        { color: "#80502080", alpha: "On", expected: "srgba(128,80,32,0.501961)" },
        { color: "#80502080", alpha: "Discrete", extract: true, expected: "8080" },
        { color: "#20508040", alpha: "Deactivate", expected: "srgba(32,80,128,0.25098)" },
        { color: "#20508040", alpha: "Discrete", expected: "srgba(32,80,128,0.25098)" },
        { color: "graya(120,0.5)", alpha: "Opaque", expected: "graya(120,1)" }
    ])(`sync: $color -alpha $alpha (extract=$extract)`, async ({ color, alpha, extract, expected }) => {
        const files = new Map([["/out", Buffer.from("KEEP")]]);

        const argv = [`xc:${color}`, "-alpha", alpha, ...(extract
            ? ["-alpha", "extract", "-endian", "MSB", "-depth", "16", "gray:/out"]
            : ["-format", "%[pixel:p{0,0}]", "info:/out"])];

        const result = runMagickCliSync(argv, files);
        expect({ ...result }).toEqual({ exitCode: 0, stdout: "", stderr: "" });
        const output = files.get("/out")!;
        expect(Buffer.from(output).toString(extract ? "hex" : "utf8")).toBe(expected);
    });
