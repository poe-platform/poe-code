import { expect, it } from "vitest";

import { runConvertCli } from "./index.js";

function miff(width: number, height: number, pixels: readonly number[]): Uint8Array {
    return Buffer.concat([Buffer.from(`id=ImageMagick version=1.0\nclass=DirectClass colors=0 matte=True\ncolumns=${width} rows=${height} depth=8\ncolorspace=CMYK compression=None\n\f\n:\x1a`), Buffer.from(pixels)]);
}

// ImageMagick 7.1.2-37: unchanged dimensions with UndefinedFilter retain hidden
// inks. MorphImages interpolates C, M, Y, K and alpha independently.
for (const [width, height] of [[1, 1], [2, 1], [2, 2]] as const)
for (const partial of [false, true])
for (const reverse of [false, true])
for (const count of [1, 2, 4])
it(`retains hidden CMYK inks: ${width}x${height}, partial=${partial}, reverse=${reverse}, count=${count}`, async () => {
    const a = Array.from({ length: width * height }, (_, i) => [200, 100, 40, 80, i % 2 ? partial ? 85 : 255 : 0]).flat();
    const b = Array.from({ length: width * height }, (_, i) => [55, 155, 215, 175, partial ? i % 2 ? 170 : 85 : 255]).flat();
    const [first, second] = reverse ? [b, a] as const : [a, b] as const;
    const files = new Map([["/a.miff", miff(width, height, first)], ["/b.miff", miff(width, height, second)]]);
    const result = await runConvertCli(["/a.miff", "/b.miff", "-morph", String(count), "-depth", "8", "cmyka:/out"], files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    const expected = [first, ...Array.from({ length: count }, (_, frame) => first.map((value, i) =>
        Math.round((value * (count - frame) + second[i]! * (frame + 1)) / (count + 1)))), second].flat();
    expect([...files.get("/out")!]).toEqual(expected);
});

it.each([
    { count: 0, filter: [], expected: [] },
    { count: 1, filter: [], expected: [128, 128, 128, 128, 128] },
    { count: 1, filter: ["-filter", "Point"], expected: [28, 78, 108, 88, 128] },
])("keeps original MIFF endpoints with count=$count and filter=$filter", async ({ count, filter, expected }) => {
    const fixtures = [
        "aWQ9SW1hZ2VNYWdpY2sgdmVyc2lvbj0xLjAKY2xhc3M9RGlyZWN0Q2xhc3MgY29sb3JzPTAgbWF0dGU9VHJ1ZQpjb2x1bW5zPTEgcm93cz0xIGRlcHRoPTgKY29sb3JzcGFjZT1DTVlLIGNvbXByZXNzaW9uPU5vbmUKDAo6GshkKFAA",
        "aWQ9SW1hZ2VNYWdpY2sgdmVyc2lvbj0xLjAKY2xhc3M9RGlyZWN0Q2xhc3MgY29sb3JzPTAgbWF0dGU9VHJ1ZQpjb2x1bW5zPTEgcm93cz0xIGRlcHRoPTgKY29sb3JzcGFjZT1DTVlLIGNvbXByZXNzaW9uPU5vbmUKDAo6Gjeb16//",
    ];
    const files = new Map(fixtures.map((value, i) => [`/${i}.miff`, Buffer.from(value, "base64")]));
    expect(await runConvertCli(["/0.miff", "/1.miff", ...filter, "-morph", String(count), "-depth", "8", "cmyka:/out"], files))
        .toMatchObject({ exitCode: 0, stderr: "" });
    expect([...files.get("/out")!]).toEqual([200, 100, 40, 80, 0, ...expected, 55, 155, 215, 175, 255]);
});
