import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI, complete raw destination bytes.

it.each([
    { space: "CMYK", method: "white", offset: 4, black: false, hex: "458abcff458abcff458abcff000000ff" },
    { space: "CMYK", method: "background", offset: 4, black: false, hex: "458abcff458abcff458abcffdb9753ff" },
    { space: "CMYK", method: "background", offset: 4, black: true, hex: "4343434343430000" },
    { space: "CMYK", method: "edge", offset: 4, black: false, hex: "458abcff458abcff458abcff458abcff" },
    { space: "CMYK", method: "background", offset: 1, black: false, hex: "458abcff042369ff458abcff458abcff" },
    { space: "sRGB", method: "white", offset: 4, black: false, hex: "458abcff458abcff458abcffffffffff" },
])(`sync: splice $space $method offset $offset black=$black matches native`, async ({ space, method, offset, black, hex }) => {

    const files = new Map<string, Uint8Array>([["/out", Buffer.from("KEEP")]]);
    const argv = [
        "-size", "3x1", "xc:#458abc", "-colorspace", space, "-background", "#2468ac",
        "-virtual-pixel", method, "-splice", `1x0+${offset}+0`,
        ...(black ? ["-channel", "K", "-separate", "+channel", "-depth", "16", "-endian", "MSB", "gray:/out"]
            : ["-colorspace", "sRGB", "-depth", "8", "rgba:/out"]),
    ];

    const result = runMagickCliSync(argv, files);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe("");
    const output = files.get("/out")!;
    expect(Buffer.from(output).toString("hex")).toBe(hex);
});
