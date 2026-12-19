import { expect, it } from "vitest";

import { runConvertCli } from "./index.js";

// ImageMagick 7.1.2-37 Q8: explicit Point resampling clears color beneath
// zero alpha before blending. UndefinedFilter preserves the source samples.
for (const colorspace of ["sRGB", "Gray"])
for (const count of [0, 1, 2, 4])
for (const alpha of [0, 85, 255])
for (const point of [false, true])
it(`morphs ${colorspace} with ${count} inserts, alpha=${alpha}, Point=${point}`, async () => {
    const first = colorspace === "Gray" ? [200, 200, 200, alpha] : [200, 100, 40, alpha];
    const second = colorspace === "Gray" ? [55, 55, 55, 255] : [55, 155, 215, 255];
    const files = new Map<string, Uint8Array>();
    for (const [index, pixel] of [first, second].entries()) {
        files.set(`/${index}.miff`, Buffer.concat([
            Buffer.from(`id=ImageMagick version=1.0\nclass=DirectClass colors=0 matte=True\ncolumns=1 rows=1 depth=8\ncolorspace=${colorspace} compression=None\n\f\n:\x1a`),
            Buffer.from(colorspace === "Gray" ? [pixel[0]!, pixel[3]!] : pixel),
        ]));
    }
    const result = await runConvertCli([
        "/0.miff", "/1.miff", ...(point ? ["-filter", "Point"] : []),
        "-morph", String(count), "-depth", "8", "rgba:/out",
    ], files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const intermediates = Array.from({ length: count }, (_, index) => {
        const fraction = (index + 1) / (count + 1);
        return first.map((sample, channel) => Math.round(
            (point && alpha === 0 && channel < 3 ? 0 : sample) * (1 - fraction) + second[channel]! * fraction,
        ));
    });
    expect([...files.get("/out")!]).toEqual([first, ...intermediates, second].flat());
});
