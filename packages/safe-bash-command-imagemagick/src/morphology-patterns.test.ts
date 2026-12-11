import { expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { runConvertCli, runConvertCliSync } from "./index.js";
import fixtures from "./morphology-pattern-fixtures.json" with { type: "json" };

// Pixel oracles captured with ImageMagick 7.1.2-35 Q16-HDRI.
for (const fixture of fixtures)
for (const test of fixture.cases)

it(`matches native ${test.method} ${test.kernel} (${fixture.name}, sync)`, async () => {
    const pixels = Buffer.from(fixture.input, "hex");
    const input = await sharp(pixels, { raw: { width: fixture.width, height: fixture.height, channels: 1 } }).png().toBuffer();
    const files = new Map([["/in.png", input]]);

    const args = ["/in.png", "-morphology", test.method, test.kernel, "/out.png"];
    const result = runConvertCliSync(args, files);
    expect(result).toMatchObject({ exitCode: 0 });
    const output = decodeImage(files.get("/out.png")!);
    const expected = Uint8Array.from(Array.from(Buffer.from(test.expected, "hex")).flatMap(value => [value, value, value, 255]));
    expect(output.data).toEqual(expected);
});

for (const kernel of ["Unknown", "Skeleton:999", "Peaks:10000", "3x3:0,1", "3x1:0,2,0"])
it(`rejects invalid pattern ${kernel} without replacing output`, async () => {
    const input = await sharp({ create: { width: 3, height: 3, channels: 4, background: "white" } }).png().toBuffer();
    const files = new Map([["/in.png", input], ["/out.png", input]]);
    const result = await runConvertCli(["/in.png", "-morphology", "HitAndMiss", kernel, "/out.png"], files);
    expect(result.exitCode).toBe(1);
    expect(files.get("/out.png")).toEqual(input);
});
