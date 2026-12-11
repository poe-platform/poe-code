import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAQAAAABCAMAAADO4v//AAAADFBMVEXwCiE0zFMgU+r7zSBCy93vAAAADUlEQVR4nGNgYGRiBgAADwAHhI6ZbQAAAABJRU5ErkJggg==", "base64");
const ppm = Buffer.from("UDYKNCAxCjI1NQrwCiE0zFMgU+r7zSA=", "base64");

// ImageMagick 7.1.2-35 Q16-HDRI: modulate preserves the indexed PNG palette.

    it.each([
        { name: "indexed modulate cycle", input: png, options: ["-cycle", "1", "-depth", "8"], output: "rgba:/out", expected: Buffer.from("52ae65ff4867c2ffcfb44cffc23846ff", "hex") },
        { name: "indexed modulate properties", input: png, options: ["-format", "%r;%[channels];%k"], output: "info:/out", expected: Buffer.from("PseudoClass sRGB ;srgb  4.0;4") },
        { name: "indexed modulate pixels", input: png, options: ["-depth", "8"], output: "rgba:/out", expected: Buffer.from("c23846ff52ae65ff4867c2ffcfb44cff", "hex") },
        { name: "direct modulate cycle", input: ppm, options: ["-cycle", "1", "-depth", "8"], output: "rgba:/out", expected: Buffer.from("52ae65ffcfb44cffc23846ff4867c2ff", "hex") },
    ])(`sync: $name`, async ({ input, options, output, expected }) => {
        const files = new Map<string, Uint8Array>([["/in", input], ["/out", Buffer.from("KEEP")]]);

        const args = ["/in", "-modulate", "100,60", ...options, output];
        const stderr = "";
        const result = runConvertCliSync(args, files);
        expect(result.exitCode, typeof result.stderr === "string" ? result.stderr : stderr).toBe(0);
        const actual = files.get("/out")!;
        expect([...actual]).toEqual([...expected]);
    });
