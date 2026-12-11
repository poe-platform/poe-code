import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI reference outputs for palette channel extraction.

    it.each([
        { name: "palette red properties", palette: true, channel: "R", options: ["-format", "%r|%[channels]|"], output: "info:/out", expected: Buffer.from("DirectClass Gray |gray  1.0|") },
        { name: "direct red properties", palette: false, channel: "R", options: ["-format", "%r|%[channels]|"], output: "info:/out", expected: Buffer.from("DirectClass Gray |gray  1.0|") },
        { name: "palette red samples", palette: true, channel: "R", options: [], output: "gray:/out", expected: Buffer.from("2797", "hex") },
        { name: "palette alpha samples", palette: true, channel: "A", options: [], output: "gray:/out", expected: Buffer.from("af60", "hex") },
        { name: "palette red cycle", palette: true, channel: "R", options: ["-cycle", "1"], output: "gray:/out", expected: Buffer.from("9727", "hex") },
        { name: "palette alpha cycle", palette: true, channel: "A", options: ["-cycle", "1"], output: "gray:/out", expected: Buffer.from("60af", "hex") },
    ])(`sync: $name`, async ({ palette, channel, options, output, expected }) => {
        const files = new Map<string, Uint8Array>([["/out", Buffer.from("KEEP")]]);

        const args = ["xc:#274d93af", "xc:#97683560", "+append", ...(palette ? ["-type", "PaletteAlpha"] : []), "-channel", channel, "-separate", "+channel", ...options, "-depth", "8", output];
        const stderr = "";
        const result = runConvertCliSync(args, files);
        expect(result.exitCode, typeof result.stderr === "string" ? result.stderr : stderr).toBe(0);
        const actual = files.get("/out")!;
        expect([...actual]).toEqual([...expected]);
    });
