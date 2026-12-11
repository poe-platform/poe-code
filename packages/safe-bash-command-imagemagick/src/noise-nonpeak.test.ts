import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runMagickCliSync, runMogrifyCliSync } from "./index.js";

const input = Buffer.concat([Buffer.from("P6\n5 3\n255\n"), Buffer.from(
    [1, 2, 3, 1, 4, 2, 1, 4, 4, 3, 3, 2, 1, 3, 4].flatMap(i => [i * 40, i * 20, 255 - i * 30]))]);
// ImageMagick 7.1.2-35 Q16-HDRI, -noise geometry -depth 8 rgb:-.
const fixtures = [
    { geometry: "3", expected: "5028c35028c35028c3783ca5783ca55028c35028c35028c3783ca5783ca55028c35028c35028c3783ca5783ca5" },
    { geometry: "3x1", expected: "5028c35028c35028c3783ca52814e12814e15028c32814e1783ca5a050875028c35028c35028c3783ca5783ca5" },
];

for (const options of [[], ["-quiet"], ["-quiet", "+quiet"], ["-regard-warnings"]])
for (const shorthand of [true, false])
it.each(fixtures)(`sync: NonPeak shorthand=${shorthand}, options=${options} ($geometry)`, async ({ geometry, expected }) => {

    const files = new Map([["/in.ppm", input]]);

    const argv = [...options, "/in.ppm", ...(shorthand ? ["-noise"] : ["-statistic", "NonPeak"]), geometry, "-depth", "8", "rgb:-"];
    const stdout: Uint8Array[] = [];
    let stderr = "", exitCode: number;
    {
        const result = runMagickCliSync(argv, files);
        ({ exitCode, stderr } = result);
        stdout.push(result.stdoutBytes ?? new TextEncoder().encode(result.stdout));
    }
    expect.soft(exitCode).toBe(0);
    expect.soft(stderr).toBe(shorthand && (options.length !== 1 || options[0] !== "-quiet")
        ? `magick: option has been replaced '-noise', use "-statistic NonPeak" at CLI arg ${options.length + 2}\n` : "");
    expect(Buffer.concat(stdout).toString("hex")).toBe(expected);
});

it.each(fixtures)(`sync: mogrify consumes the noise geometry ($geometry)`, async ({ geometry, expected }) => {

    const files = new Map<string, Uint8Array>([["/in.ppm", input]]);

    const argv = ["-noise", geometry, "-depth", "8", "/in.ppm"];
    const result = runMogrifyCliSync(argv, files);
    expect(result).toMatchObject({ exitCode: 0, stdout: "" });
    expect(result.stderr).toContain('option has been replaced \'-noise\', use "-statistic NonPeak"');
    const output = decodeImage(files.get("/in.ppm")!);
    expect(Buffer.from(output.data.filter((_, index) => index % 4 !== 3)).toString("hex")).toBe(expected);
});
