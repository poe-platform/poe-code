import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import sharp from "@poe-code/image-ast";
import { decodeImage } from "@poe-code/image-ast/portable";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runConvertCli, runConvertCliSync } from "./index.js";

it.each([
    ["64x32", "xc:red", []],
    ["64x33", "xc:red", []],
    ["129x16", "xc:red", []],
    ["46x45", "xc:#ff000080", []],
    ["64x33", "gradient:red-blue", []],
    ["64x33", "plasma:red-blue", ["-seed", "23"]],
    ["70x46", "xc:red", ["-resize", "60x40!"]],
    ["70x46", "xc:red", ["-resize", "200%"]],
    ["70x46", "xc:red", ["-extent", "80x50"]],
    ["64x65", "xc:gray50", ["-colorspace", "sRGB"]],
] as const)("writes paged 8-bit TIFF pixels for %s %s %j", async (size, source, operations) => {
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    const files = new Map<string, Uint8Array>();
    const args = ["-size", size, source, ...operations, "-depth", "8", "-write", "/copy.tif", "/out.tif"];
    expect(runConvertCliSync(args, files)).toMatchObject({ exitCode: 0, stderr: "" });
    expect(await runConvertCli(args, { filesystem:filesystem, cwd: "/" })).toMatchObject({ exitCode: 0, stderr: "" });
    for (const path of ["/copy.tif", "/out.tif"]) {
        const expected = decodeImage(files.get(path)!);
        const actual = decodeImage(await readFuseFile(filesystem, path));
        expect(actual.width).toBe(expected.width);
        expect(actual.height).toBe(expected.height);
        expect(actual.channels).toBe(expected.channels);
        expect(actual.bitsPerSample).toBe(8);
        expect(actual.data).toEqual(expected.data);
    }
});

it.each([
    ["-resize", "60x40!"],
    ["-resize", "200%"],
    ["-extent", "80x50"],
])("writes TIFF after transforming an 8-bit PNG with %s %s", async (operation, geometry) => {
    const pixels = Uint8Array.from({ length: 70 * 46 * 3 }, (_, index) => index % 251);
    const input = sharp(pixels, { raw: { width: 70, height: 46, channels: 3 } }).png().toBufferSync();
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    const files = new Map([["/in.png", input]]);
    await writeFuseFile(filesystem, "/in.png", input);
    const args = ["/in.png", operation, geometry, "/out.tif"];
    expect(runConvertCliSync(args, files)).toMatchObject({ exitCode: 0, stderr: "" });
    expect(await runConvertCli(args, { filesystem:filesystem, cwd: "/" })).toMatchObject({ exitCode: 0, stderr: "" });
    const expected = decodeImage(files.get("/out.tif")!);
    const actual = decodeImage(await readFuseFile(filesystem, "/out.tif"));
    expect(actual.width).toBe(expected.width);
    expect(actual.height).toBe(expected.height);
    expect(actual.bitsPerSample).toBe(8);
    expect(actual.data).toEqual(expected.data);
});

it.each(["none", "lzw", "zip"])("scans later pages for color in multipage TIFF with %s compression", async compression => {
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    const files = new Map<string, Uint8Array>();
    const args = ["-size", "64x65", "xc:gray50", "-colorspace", "sRGB", "(", "+clone", "-fill", "red", "-draw", "point 63,64", ")", "-alpha", "off", "-depth", "8", "-compress", compression, "/out.tif"];
    expect(runConvertCliSync(args, files)).toMatchObject({ exitCode: 0, stderr: "" });
    expect(await runConvertCli(args, { filesystem:filesystem, cwd: "/" })).toMatchObject({ exitCode: 0, stderr: "" });
    const bytes = await readFuseFile(filesystem, "/out.tif");
    for (const page of [0, 1]) {
        const actual = decodeImage(bytes, { page });
        expect(actual.channels).toBe(page === 0 ? 1 : 3);
        expect(actual.data).toEqual(decodeImage(files.get("/out.tif")!, { page }).data);
    }
});

it("writes large RGBA TIFF through the public command", async () => {
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    const argumentValues = createCommandArguments(["-size", "64x33", "xc:#ff000080", "-depth", "8", "/out.tif"]);
    let stderr = "";
    const result = await createMagickCommand().execute({
        command: "magick", args: argumentValues.args, argumentValues, cwd: "/", env: {}, fs: filesystem,
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    expect(result.exitCode).toBe(0);
    expect(stderr).toBe("");
    const image = decodeImage(await readFuseFile(filesystem, "/out.tif"));
    expect([image.width, image.height, image.channels, image.bitsPerSample]).toEqual([64, 33, 4, 8]);
    expect(image.data).toEqual(Uint8Array.from({ length: 64 * 33 * 4 }, (_, index) => [255, 0, 0, 128][index % 4]!));
});
