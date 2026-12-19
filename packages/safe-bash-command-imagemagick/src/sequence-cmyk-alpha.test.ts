import { expect, it } from "vitest";

import { runConvertCli, runMagickCliSync } from "./index.js";

const fixtures = [
    "aWQ9SW1hZ2VNYWdpY2sgdmVyc2lvbj0xLjAKY2xhc3M9RGlyZWN0Q2xhc3MgY29sb3JzPTAgbWF0dGU9VHJ1ZQpjb2x1bW5zPTEgcm93cz0xIGRlcHRoPTgKY29sb3JzcGFjZT1DTVlLIGNvbXByZXNzaW9uPU5vbmUKDAo6GgoUHigy",
    "aWQ9SW1hZ2VNYWdpY2sgdmVyc2lvbj0xLjAKY2xhc3M9RGlyZWN0Q2xhc3MgY29sb3JzPTAgbWF0dGU9VHJ1ZQpjb2x1bW5zPTEgcm93cz0xIGRlcHRoPTgKY29sb3JzcGFjZT1DTVlLIGNvbXByZXNzaW9uPU5vbmUKDAo6GjI8RlBa",
];

// Exact CMYKA8 expectations; Median selects the upper tuple by channel sum.
for (const count of [1, 2])
it.each([
    { operation: "identity", expected: [10, 20, 30, 40, 50] },
    { operation: "Mean", expected: [30, 40, 50, 60, 70] },
    { operation: "Min", expected: [10, 20, 30, 40, 50] },
    { operation: "Max", expected: [50, 60, 70, 80, 90] },
    { operation: "Median", expected: [50, 60, 70, 80, 90] },
    { operation: "Multiply", expected: [2, 5, 8, 13, 18] },
])(`reduces CMYK alpha independently of black (${count} inputs, $operation)`, ({ operation, expected }) => {
    const files = new Map<string, Uint8Array>(fixtures.slice(0, operation === "identity" ? 1 : count)
        .map((fixture, index) => [`/${index}.miff`, Buffer.from(fixture, "base64")]));
    const result = runMagickCliSync([...files.keys(),
        ...(operation === "identity" ? [] : ["-evaluate-sequence", operation]),
        "-depth", "8", "cmyka:/out"], files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    expect([...files.get("/out")!]).toEqual(count === 1 ? [10, 20, 30, 40, 50] : expected);
});

it("preserves CMYK alpha through the asynchronous convert API", async () => {
    const files = new Map<string, Uint8Array>(fixtures.map((fixture, index) => [`/${index}.miff`, Buffer.from(fixture, "base64")]));
    const result = await runConvertCli([...files.keys(), "-evaluate-sequence", "Mean", "-depth", "8", "cmyka:/out"], files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    expect([...files.get("/out")!]).toEqual([30, 40, 50, 60, 70]);
});

for (const depth of [8, 16])
it.each([
    { name: "alpha outweighs black", pixels: [[10, 20, 30, 100, 0], [10, 20, 30, 0, 200]], selected: 1 },
    { name: "black outweighs alpha", pixels: [[10, 20, 30, 200, 0], [10, 20, 30, 0, 100]], selected: 0 },
    { name: "equal sums retain input order", pixels: [[10, 20, 30, 100, 0], [10, 20, 30, 0, 100]], selected: 1 },
])(`ranks CMYK Median using independent black and alpha at ${depth} bits ($name)`, ({ pixels, selected }) => {
    const files = new Map<string, Uint8Array>(pixels.map((pixel, index) => {
        const miff = Buffer.from(fixtures[0]!, "base64");
        miff.set(pixel, miff.length - 5);
        return [`/${index}.miff`, miff];
    }));
    const result = runMagickCliSync([...files.keys(), "-evaluate-sequence", "Median",
        "-depth", String(depth), "-endian", "MSB", "cmyka:/out"], files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    expect([...files.get("/out")!]).toEqual(pixels[selected]!.flatMap(sample => depth === 16 ? [sample, sample] : [sample]));
});
