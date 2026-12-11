import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

it.each([
    ["C", "00ab4f2e5f006176be006176"],
    ["RGB", "00ab4f2e5f555876be006176"],
    ["A", "00ab4f2ebe006176be006176"],
    ["K", "00ab4f2ebe006152be006176"],
    ["CMYK", "00ab4f2e5f555852be006176"],
    [undefined, "00ab4f2e5f555852be006176"]
])(`honors CMYK morph channel selection %s (sync)`, async (channels, hex) => {
    // Native ImageMagick 7.1.2-35 Q16-HDRI: both endpoints and the midpoint.
    const args = ["xc:#d14590", "xc:#238955", "-colorspace", "CMYK",
        ...(channels ? ["-channel", channels] : []), "-morph", "1", "+channel", "+append", "-depth", "8", "cmyk:/out"];
    const files = new Map<string, Uint8Array>();

    const stderr = "";

    const result = runConvertCliSync(args, files);
    expect(result).toMatchObject({ exitCode: 0 });
    expect(stderr).toBe("");
    const output = files.get("/out")!;
    expect(Buffer.from(output).toString("hex")).toBe(hex);
});
