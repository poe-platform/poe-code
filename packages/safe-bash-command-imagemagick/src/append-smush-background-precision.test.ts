import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick Q16-HDRI preserves every background quantum in the uncovered pixels.

for (const operator of ["-append", "+append", "-smush", "+smush"])
it.each([
    ["#123456789abc789a", "123456789abc789a"],
    ["#123456789abc", "123456789abcffff"],
    ["#1111222233334444", "1111222233334444"],
])(`sync ${operator}: preserves padding samples for %s`, async (background, padding) => {

    const files = new Map<string, Uint8Array>();
    const argv = ["-size", "2x1", "xc:red", "-size", "1x2", "xc:blue", "-background", background,
        operator, ...(operator.endsWith("smush") ? ["0"] : []), "-depth", "16", "-endian", "MSB", "rgba:/out"];

    const result = runMagickCliSync(argv, files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const bytes = files.get("/out")!;
    const red = "ffff00000000ffff", blue = "00000000ffffffff";
    expect(Buffer.from(bytes).toString("hex")).toBe(operator.startsWith("-")
        ? red + red + blue + padding + blue + padding
        : red + red + blue + padding + padding + blue);
});

for (const operator of ["-append", "+append", "-smush", "+smush"])
it.each([
    { space: "CMYK", output: "cmyka", crop: "1x1+1+1", expected: "1c293852547b70a3ffff" },
    { space: "CMYK", output: "rgba", crop: "1x1+1+1", expected: "7f976fd2600dffff" },
    { space: "sRGB", output: "rgba", crop: "1x1+1+1", expected: "7f976fd2600dffff" },
    { space: "CMYK", output: "cmyka", crop: "1x1+0+0", expected: "0000ffffffff0000ffff" },
])(`sync ${operator}: preserves CMYK background $space $output $crop`, async ({ space, output, crop, expected }) => {

    const files = new Map<string, Uint8Array>();
    const argv = ["-size", "2x1", "xc:red", "-size", "1x2", "xc:blue", "-colorspace", space,
        "-background", "cmyk(11%,22%,33%,44%)", operator, ...(operator.endsWith("smush") ? ["0"] : []),
        "-crop", crop, "+repage", ...(output === "rgba" ? ["-colorspace", "sRGB"] : []),
        "-depth", "16", "-endian", "MSB", `${output}:/out`];

    const result = runMagickCliSync(argv, files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const bytes = files.get("/out")!;
    expect(Buffer.from(bytes).toString("hex")).toBe(expected);
});

it(`sync: standalone CMYK canvas retains RGB precision`, async () => {

    const files = new Map<string, Uint8Array>();
    const argv = ["xc:cmyk(11%,22%,33%,44%)", "-colorspace", "sRGB", "-depth", "16", "-endian", "MSB", "rgba:/out"];
    const result = runMagickCliSync(argv, files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const bytes = files.get("/out")!;
    expect(Buffer.from(bytes).toString("hex")).toBe("7f976fd2600dffff");
});
