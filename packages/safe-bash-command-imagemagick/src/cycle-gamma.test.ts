import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAQAAAABCAMAAADO4v//AAAADFBMVEXwCiE0zFMgU+r7zSBCy93vAAAADUlEQVR4nGNgYGRiBgAADwAHhI6ZbQAAAABJRU5ErkJggg==", "base64");
const ppm = Buffer.from("UDYKNCAxCjI1NQrwCiE0zFMgU+r7zSA=", "base64");

// ImageMagick 7.1.2-35 Q16-HDRI: gamma makes the indexed PNG DirectClass.

    it.each([
        { name: "indexed gamma cycle", input: png, options: ["-cycle", "1", "-depth", "8"], output: "rgba:/out", expected: Buffer.from("fde55aff5a91f4fff7325cff73e491ff", "hex") },
        { name: "indexed gamma properties", input: png, options: ["-format", "%r;%[channels];%k"], output: "info:/out", expected: Buffer.from("DirectClass sRGB ;srgb  3.0;4") },
        { name: "indexed gamma pixels", input: png, options: ["-depth", "8"], output: "rgba:/out", expected: Buffer.from("f7325cff73e491ff5a91f4fffde55aff", "hex") },
        { name: "direct gamma cycle", input: ppm, options: ["-cycle", "1", "-depth", "8"], output: "rgba:/out", expected: Buffer.from("fde55aff5a91f4fff7325cff73e491ff", "hex") },
    ])(`sync: $name`, async ({ input, options, output, expected }) => {
        const files = new Map<string, Uint8Array>([["/in", input], ["/out", Buffer.from("KEEP")]]);

        const args = ["/in", "-gamma", "2", ...options, output];
        const stderr = "";
        const result = runConvertCliSync(args, files);
        expect(result.exitCode, typeof result.stderr === "string" ? result.stderr : stderr).toBe(0);
        const actual = files.get("/out")!;
        expect([...actual]).toEqual([...expected]);
    });
