import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAQAAAABCAMAAADO4v//AAAADFBMVEXwCiE0zFMgU+r7zSBCy93vAAAADUlEQVR4nGNgYGRiBgAADwAHhI6ZbQAAAABJRU5ErkJggg==", "base64");
const ppm = Buffer.from("UDYKNCAxCjI1NQrwCiE0zFMgU+r7zSA=", "base64");

// ImageMagick 7.1.2-35 Q16-HDRI reference outputs for indexed colorspace conversion.

    it.each([
        { name: "indexed Gray properties", input: png, space: "Gray", options: ["-format", "%r;%[channels];%k"], output: "info:/out", expected: Buffer.from("DirectClass Gray ;gray  1.0;4") },
        { name: "indexed CMYK properties", input: png, space: "CMYK", options: ["-format", "%r;%[channels];%k"], output: "info:/out", expected: Buffer.from("DirectClass CMYK ;cmyk  4.0;4") },
        { name: "indexed Gray cycle", input: png, space: "Gray", options: ["-cycle", "1", "-depth", "8"], output: "rgba:/out", expected: Buffer.from("535353ffcacacaffa3a3a3ff3d3d3dff", "hex") },
        { name: "direct Gray cycle", input: ppm, space: "Gray", options: ["-cycle", "1", "-depth", "8"], output: "rgba:/out", expected: Buffer.from("535353ffcacacaffa3a3a3ff3d3d3dff", "hex") },
        { name: "direct CMYK properties", input: ppm, space: "CMYK", options: ["-format", "%r;%[channels];%k"], output: "info:/out", expected: Buffer.from("DirectClass CMYK ;cmyk  4.0;4") },
    ])(`sync: $name`, async ({ input, space, options, output, expected }) => {
        const files = new Map<string, Uint8Array>([["/in", input], ["/out", Buffer.from("KEEP")]]);

        const args = ["/in", "-colorspace", space, ...options, output];
        const stderr = "";
        const result = runConvertCliSync(args, files);
        expect(result.exitCode, typeof result.stderr === "string" ? result.stderr : stderr).toBe(0);
        const actual = files.get("/out")!;
        expect([...actual]).toEqual([...expected]);
    });
