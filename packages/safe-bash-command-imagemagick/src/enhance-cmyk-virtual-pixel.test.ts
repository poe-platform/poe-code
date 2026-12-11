import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Raw CMYK reference bytes from ImageMagick 7.1.2-35 Q16-HDRI.

    it.each([
        { color: "cmyk(100%,100%,100%,95%)", method: "white", expected: "fffffffffffffdb1" },
        { color: "cmyk(100%,100%,100%,95%)", method: "edge", expected: "fffffffffffff333" },
        { color: "cmyk(50%,50%,50%,46%)", method: "gray", expected: "8000800080007e28" },
        { color: "cmyk(50%,50%,50%,46%)", method: "edge", expected: "80008000800075c3" },
    ])(`sync: enhances $color with $method virtual pixels`, async ({ color, method, expected }) => {
        const args = [`xc:${color}`, "-virtual-pixel", method, "-enhance",
            "-depth", "16", "-endian", "MSB", "cmyk:/out"];
        const files = new Map<string, Uint8Array>();

        let stderr = "";
        const result = runMagickCliSync(args, files);
        stderr = String(result.stderr);
        expect({ exitCode: result.exitCode, stderr }).toEqual({ exitCode: 0, stderr: "" });
        const output = files.get("/out")!;
        expect(Buffer.from(output).toString("hex")).toBe(expected);
    });
