import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage, encodeImage } from "@poe-code/image-ast";

import { runMagickCli, runMagickCliSync } from "./index.js";
import fixture from "./sepia-cmyk-fixtures.json" with { type: "json" };

// ImageMagick 7.1.2-35 Q16-HDRI: PNG32 output decoded with -depth 8 rgba:-.

it.each(fixture.cases)(`tones working CMYK channels and alpha (sync): $args`, async ({ args, rgba }) => {
    const input = Buffer.from(fixture.input, "base64");
    const files = new Map([["in.png", input]]);

    const argv = ["in.png", ...args, "PNG32:out.png"];
    const result = runMagickCliSync(argv, files);
    expect(result.exitCode).toBe(0);
    const output = decodeImage(files.get("out.png")!);
    expect([output.width, output.height]).toEqual([11, 9]);
    expect(Buffer.from(output.data).toString("hex")).toBe(rgba);
});

it("uses the global CMYK histogram across retained storage chunks", async () => {
    const image = decodeImage(Buffer.from(fixture.input, "base64"));
    const data = Uint8Array.from({ length: image.data.length * 80 }, (_, i) => image.data[i % image.data.length]!);
    const input = encodeImage({ ...image, height: image.height * 80, data }, { format: "png" }).data;
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.png", input);
    const reference = fixture.cases[0]!;
    const result = await runMagickCli(["in.png", ...reference.args, "PNG32:out.png"], { filesystem: fs, cwd: "/" });
    expect(result.exitCode, result.stderr).toBe(0);
    const output = decodeImage(await readFuseFile(fs, "/out.png"));
    expect(Buffer.from(output.data).toString("hex")).toBe(reference.rgba.repeat(80));
});
