import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

const input = Buffer.concat([
    Buffer.from("P6\n5 3\n255\n"),
    Buffer.from(Array.from({ length: 15 }, (_, i) => [i * 17, i * 47 % 256, 200 - i * 7]).flat())
]);

// ImageMagick 7.1.2-35 Q16-HDRI: in.ppm -virtual-pixel METHOD -colorspace CMYK
// -rotational-blur 130 -channel K -separate -depth 8 gray:-.

it.each([
    { virtualPixel: "white", expected: "304c4e553f4a506854567d48404188" },
    { virtualPixel: "gray", expected: "304c4e553f39506854454a48404155" },
    { virtualPixel: "black", expected: "304c4e553f28506854341748404122" },
    { virtualPixel: "edge", expected: "304c4e553f31506854382e48404131" }
])(`sync: blurs CMYK black ink with $virtualPixel virtual pixels`, async ({ virtualPixel, expected }) => {
    const argv = ["in.ppm", "-virtual-pixel", virtualPixel, "-colorspace", "CMYK",
        "-rotational-blur", "130", "-channel", "K", "-separate", "-depth", "8", "gray:-"];

    const files = new Map([["in.ppm", input]]);

    let stderr = "";
    const result = runConvertCliSync(argv, files);
    if (typeof result.stderr === "string") stderr = result.stderr;
    expect(result.exitCode, stderr).toBe(0);
    expect(stderr).toBe("");
    const bytes = Buffer.from("stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : []);
    expect(bytes.toString("hex")).toBe(expected);
});
