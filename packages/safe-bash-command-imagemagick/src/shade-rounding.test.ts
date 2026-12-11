import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI, including the sample before integer encoding.

    it.each([
        { color: "#803040", angle: "0x30", output: ["-depth", "8", "rgb:"], expected: "7f7f7f" },
        { color: "#803040", angle: "0x30", output: ["-endian", "MSB", "-depth", "16", "rgb:"], expected: "7fff7fff7fff" },
        { color: "#803040", angle: "0x30", output: ["-precision", "15", "-format", "%[fx:65535*p.r]", "info:"], expected: "32767.498046875" },
        { color: "#203040", angle: "0x30", output: ["-depth", "8", "rgb:"], expected: "808080" },
        { color: "#803040", angle: "0x45", output: ["-depth", "8", "rgb:"], expected: "b4b4b4" },
    ])(`sync: shades $color at $angle to $expected`, async ({ color, angle, output, expected }) => {

        const files = new Map<string, Uint8Array>();
        const argv = [`xc:${color}`, "-shade", angle, ...output.slice(0, -1), `${output.at(-1)}${"/out"}`];

        const result = runMagickCliSync(argv, files);
        expect({ ...result }).toMatchObject({ exitCode: 0, stderr: "" });
        const bytes = files.get("/out")!;
        expect(Buffer.from(bytes).toString(output.at(-1) === "info:" ? "utf8" : "hex")).toBe(expected);
    });
