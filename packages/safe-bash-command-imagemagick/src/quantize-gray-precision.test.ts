import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI: retain gray quantum fractions until output.

    it.each([
        { name: "palette mean", inputs: ["xc:#dcbe28", "xc:#c8b42d", "+append"], options: ["-colors", "1"], depth: "8", expected: "b4b4b4b4b4b4" },
        { name: "16-bit sample", inputs: ["xc:#0a46dc"], options: ["-colors", "16"], depth: "16", expected: "445644564456" },
        { name: "unique palette sample", inputs: ["xc:#0a46dc"], options: ["-colors", "16", "-unique-colors"], depth: "16", expected: "445644564456" },
        { name: "samples across raster chunks", inputs: ["-size", "1025x1", "xc:#0a46dc"], options: ["-colors", "16"], depth: "16", expected: "445644564456".repeat(1025) },
    ])(`retains gray quantization precision for $name (sync)`, async ({ inputs, options, depth, expected }) => {

        const files = new Map<string, Uint8Array>();
        const argv = [...inputs, "-quantize", "Gray", ...options, "-depth", depth, "-endian", "MSB", "rgb:/out"];

        const stderr = "";
        const result = runMagickCliSync(argv, files);
        expect(result.exitCode, stderr).toBe(0);
        const bytes = files.get("/out")!;
        expect(Buffer.from(bytes).toString("hex")).toBe(expected);
    });
