import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI recorded references.
const references = JSON.parse(readFileSync(new URL("./fixtures/raise-size-native.json", import.meta.url), "utf8"));

for (const option of ["-raise", "+raise"])
it.each(["6x1", "7x2", "1x5", "1x6", "5"])(`rejects oversized ${option} %s without output, sync`, async geometry => {
    const input = await sharp({ create: { width: 12, height: 10, channels: 3, background: { r: 64, g: 96, b: 128 } } }).png().toBuffer();
    const files = new Map([["input.png", input]]), filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/input.png", input);
    const args = ["input.png", option, geometry, "out.png"];
    const result = runConvertCliSync(args, files);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("size must exceed bevel width");
    expect(files.has("out.png")).toBe(false);
    expect((await readFuseDirectory(filesystem, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(["input.png"]);
});

for (const option of ["-raise", "+raise"])
it.each([8, 16])(`matches native largest valid bevel for ${option}, sync, depth %s`, async depth => {
    const input = readFileSync(new URL(`./fixtures/raise-size-input${depth}.png`, import.meta.url));
    const files = new Map([["input.png", new Uint8Array(input)]]);

    const args = ["input.png", option, "5x4", "out.png"];
    const result = runConvertCliSync(args, files);
    expect(result.exitCode, result.stderr).toBe(0);
    const output = files.get("out.png")!;
    const pixels = depth === 16 ? decodeImage(output).data16! : decodeImage(output).data;
    expect(createHash("sha256").update(JSON.stringify(Array.from(pixels))).digest("hex")).toBe(references[`${option} ${"5x4"} ${depth}`]);
});
