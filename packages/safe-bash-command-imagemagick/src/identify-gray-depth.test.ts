import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { runIdentifyCliSync, runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: identical 3x1 opaque black samples, PNG type 0.
// -size 3x1 xc:black -strip -define png:bit-depth=N -define png:color-type=0 png:-
const inputs = [
    [1, "iVBORw0KGgoAAAANSUhEUgAAAAMAAAABAQAAAAAzmykZAAAACklEQVQI12NgAAAAAgAB4iG8MwAAAABJRU5ErkJggg=="],
    [2, "iVBORw0KGgoAAAANSUhEUgAAAAMAAAABAgAAAAB0O1PJAAAACklEQVQI12NgAAAAAgAB4iG8MwAAAABJRU5ErkJggg=="],
    [4, "iVBORw0KGgoAAAANSUhEUgAAAAMAAAABBAAAAAD7e6ZpAAAAC0lEQVQI12NgYAAAAAMAASDVlMcAAAAASUVORK5CYII="],
    [8, "iVBORw0KGgoAAAANSUhEUgAAAAMAAAABCAAAAAA+i0toAAAADElEQVQI12NgYGAAAAAEAAEnNCcKAAAAAElFTkSuQmCC"],
    [16, "iVBORw0KGgoAAAANSUhEUgAAAAMAAAABEAAAAABuG5crAAAAD0lEQVQI12NgYGBgYGAAAAAHAAFf/HSpAAAAAElFTkSuQmCC"],
] as const;

for (const ping of [false, true])
it.each(inputs)(`sync ping=${ping}: preserves %i-bit grayscale precision`, async (depth, base64) => {
    const bytes = new Uint8Array(Buffer.from(base64, "base64")), original = bytes.slice(), path = "/input.png";
    const files = new Map([[path, bytes]]), filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, path, bytes);
    const args = [...(ping ? ["-ping"] : []), "-format", "%[bit-depth]|%[png:IHDR.bit-depth-orig]|%[png:IHDR.bit_depth]|%[png:IHDR.color-type-orig]" +
        (ping ? "" : "|%z|%[fx:mean]|%[fx:minima]|%[fx:maxima]|%[opaque]"), path];

    const result = runIdentifyCliSync(args, files);
    expect({ ...result, stdout: result.stdout, stderr: result.stderr })
        .toEqual({ exitCode: 0, stdout: `${depth === 16 ? 1 : depth}|${depth}|${depth}|0${ping ? "" : `|${depth}|0|0|0|True`}`, stderr: "" });
    expect(files.get(path)).toEqual(original);
    expect(await readFuseFile(filesystem, path)).toEqual(original);
});

it.each([
    { operations: ["-strip"], expected: "8" },
    { operations: ["-negate"], expected: "8" },
    { operations: ["-evaluate", "set", "0"], expected: "1" },
    { operations: ["-colors", "2"], expected: "1" },
])(`sync: grayscale precision follows $operations`, async ({ operations, expected }) => {
    const bytes = new Uint8Array(Buffer.from(inputs[3][1], "base64")), path = "/input.png";
    const files = new Map([[path, bytes]]);

    const args = [path, ...operations, "-format", "%[bit-depth]", "info:"];
    const result = runMagickCliSync(args, files);
    expect(result).toEqual({ exitCode: 0, stdout: expected, stderr: "" });
});
