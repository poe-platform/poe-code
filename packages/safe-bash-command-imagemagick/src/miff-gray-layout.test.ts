import { decodeImage } from "@poe-code/image-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";

import { runConvertCli, runConvertCliSync } from "./index.js";

function grayFrame(width: number, height: number, gray: number, alpha = 255): Uint8Array {
    const header = new TextEncoder().encode(`id=ImageMagick version=1.0
class=DirectClass colors=0 matte=True
columns=${width} rows=${height} depth=8
colorspace=Gray compression=None
\f\n:\x1a`);
    return Uint8Array.from([...header, ...Array.from({ length: width * height }, () => [gray, alpha]).flat()]);
}

for (const retained of [false, true])
for (const direction of ["+append", "-append"])
for (const background of ["#214365", "#21436580", "white"])
for (const shape of ["equal", "unequal", "single"])
it(`keeps MIFF grayscale append header and samples consistent: ${direction}, ${background}, ${shape}, retained=${retained}`, async () => {
    const first = grayFrame(1, 1, 10);
    const side = shape === "unequal" ? 2 : 1;
    const input = shape === "single" ? first : Uint8Array.from([...first, ...grayFrame(side, side, 100)]);
    const vertical = direction === "-append";
    const width = shape === "single" ? 1 : vertical ? side : side + 1;
    const height = shape === "single" ? 1 : vertical ? side + 1 : side;
    const padding = background === "white" ? [255, 255, 255, 255] : [33, 67, 101, background.endsWith("80") ? 128 : 255];
    const expected = Array.from({ length: width * height }, () => [...padding]);
    expected[0] = [10, 10, 10, 255];
    if (shape !== "single") {
        for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) {
            expected[(y + (vertical ? 1 : 0)) * width + x + (vertical ? 0 : 1)] = [100, 100, 100, 255];
        }
    }
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    if (retained) await writeFuseFile(fs, "/in.miff", input);
    for (const format of ["miff", "png", "graya"]) {
        const files = new Map([["/in.miff", input]]);
        const args = ["/in.miff", "-background", background, direction, "-depth", "8", `${format}:/out`];
        const result = retained ? await runConvertCli(args, { filesystem: fs, cwd: "/" }) : runConvertCliSync(args, files);
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        const bytes = retained ? await readFuseFile(fs, "/out") : files.get("/out")!;
        if (format === "miff") {
            const end = bytes.indexOf(26);
            const header = new TextDecoder().decode(bytes.subarray(0, end));
            expect(header).toContain(`columns=${width} rows=${height} depth=8`);
            expect(header).toContain("matte=True");
            const gray = header.includes("colorspace=Gray");
            expect(header).toContain(`colorspace=${gray ? "Gray" : "sRGB"}`);
            expect([...bytes.subarray(end + 1)]).toEqual(expected.flatMap(pixel => gray ? [pixel[0], pixel[3]] : pixel));
        }
        if (format !== "graya") {
            const image = decodeImage(bytes);
            expect([image.width, image.height]).toEqual([width, height]);
            expect([...image.data]).toEqual(expected.flat());
        } else if (shape !== "unequal" || background === "white") {
            expect([...bytes]).toEqual(expected.flatMap(pixel => [pixel[0], pixel[3]]));
        } else {
            expect(bytes.length).toBe(width * height * 2);
            expect([...bytes.subarray(0, 2)]).toEqual([10, 255]);
            expect([...bytes.subarray(-2)]).toEqual([100, 255]);
        }
    }
});

it.each(["+append", "-append"])("preserves the reported GrayAlpha samples through async %s MIFF", async direction => {
    const fixture = "aWQ9SW1hZ2VNYWdpY2sgdmVyc2lvbj0xLjAKY2xhc3M9RGlyZWN0Q2xhc3MgY29sb3JzPTAgbWF0dGU9VHJ1ZQpjb2x1bW5zPTEgcm93cz0xIGRlcHRoPTgKY29sb3JzcGFjZT1HcmF5IGNvbXByZXNzaW9uPU5vbmUKDAo6Ggr/aWQ9SW1hZ2VNYWdpY2sgdmVyc2lvbj0xLjAKY2xhc3M9RGlyZWN0Q2xhc3MgY29sb3JzPTAgbWF0dGU9VHJ1ZQpjb2x1bW5zPTEgcm93cz0xIGRlcHRoPTgKY29sb3JzcGFjZT1HcmF5IGNvbXByZXNzaW9uPU5vbmUKDAo6GmT/";
    const files = new Map([["/in.miff", Uint8Array.from(Buffer.from(fixture, "base64"))]]);
    expect(await runConvertCli(["/in.miff", "-background", "#214365", direction, "-depth", "8", "miff:/out"], files)).toMatchObject({ exitCode: 0, stderr: "" });
    const bytes = files.get("/out")!;
    const end = bytes.indexOf(26);
    expect(new TextDecoder().decode(bytes.subarray(0, end))).toContain("colorspace=sRGB");
    expect([...bytes.subarray(end + 1)]).toEqual([10, 10, 10, 255, 100, 100, 100, 255]);
});

for (const retained of [false, true])
it.each([25, 50, 75])(`keeps solarized GrayAlpha MIFF samples consistent at %s percent, retained=${retained}`, async percentage => {
    const input = grayFrame(2, 1, 10, 31);
    input.set([100, 127], input.length - 2);
    const files = new Map([["/in.miff", input]]);
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    if (retained) await writeFuseFile(fs, "/in.miff", input);
    const args = ["/in.miff", "-solarize", `${percentage}%`, "-depth", "8", "miff:/out"];
    const result = retained ? await runConvertCli(args, { filesystem: fs, cwd: "/" }) : runConvertCliSync(args, files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    const bytes = retained ? await readFuseFile(fs, "/out") : files.get("/out")!;
    const end = bytes.indexOf(26);
    expect(new TextDecoder().decode(bytes.subarray(0, end))).toContain("colorspace=sRGB");
    const second = percentage === 25 ? 155 : 100;
    expect([...bytes.subarray(end + 1)]).toEqual([10, 10, 10, 31, second, second, second, percentage === 25 ? 128 : 127]);
});
