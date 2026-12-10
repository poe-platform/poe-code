import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createIdentifyCommand, runIdentifyCli, runIdentifyCliSync, runMagickCli, runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: identical 3x1 opaque black samples, PNG type 0.
// -size 3x1 xc:black -strip -define png:bit-depth=N -define png:color-type=0 png:-
const inputs = [
    [1, "iVBORw0KGgoAAAANSUhEUgAAAAMAAAABAQAAAAAzmykZAAAACklEQVQI12NgAAAAAgAB4iG8MwAAAABJRU5ErkJggg=="],
    [2, "iVBORw0KGgoAAAANSUhEUgAAAAMAAAABAgAAAAB0O1PJAAAACklEQVQI12NgAAAAAgAB4iG8MwAAAABJRU5ErkJggg=="],
    [4, "iVBORw0KGgoAAAANSUhEUgAAAAMAAAABBAAAAAD7e6ZpAAAAC0lEQVQI12NgYAAAAAMAASDVlMcAAAAASUVORK5CYII="],
    [8, "iVBORw0KGgoAAAANSUhEUgAAAAMAAAABCAAAAAA+i0toAAAADElEQVQI12NgYGAAAAAEAAEnNCcKAAAAAElFTkSuQmCC"],
    [16, "iVBORw0KGgoAAAANSUhEUgAAAAMAAAABEAAAAABuG5crAAAAD0lEQVQI12NgYGBgYGAAAAAHAAFf/HSpAAAAAElFTkSuQmCC"],
] as const;

for (const mode of ["command", "map", "retained", "sync"] as const)
for (const ping of [false, true])
it.each(inputs)(`${mode} ping=${ping}: preserves %i-bit grayscale precision`, async (depth, base64) => {
    const bytes = new Uint8Array(Buffer.from(base64, "base64")), original = bytes.slice(), path = "/input.png";
    const files = new Map([[path, bytes]]), filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, path, bytes);
    const args = [...(ping ? ["-ping"] : []), "-format", "%[bit-depth]|%[png:IHDR.bit-depth-orig]|%[png:IHDR.bit_depth]|%[png:IHDR.color-type-orig]" +
        (ping ? "" : "|%z|%[fx:mean]|%[fx:minima]|%[fx:maxima]|%[opaque]"), path];
    let stdout = "", stderr = "";
    const argumentValues = createCommandArguments(args);
    const result = mode === "command" ? await createIdentifyCommand().execute({
        command: "identify", args: argumentValues.args, argumentValues, fs: filesystem, cwd: "/", env: {},
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
    }) : mode === "sync" ? runIdentifyCliSync(args, files)
        : await runIdentifyCli(args, mode === "retained" ? { filesystem:filesystem, cwd: "/" } : files);
    expect({ ...result, stdout: "stdout" in result ? result.stdout : stdout, stderr: "stderr" in result ? result.stderr : stderr })
        .toEqual({ exitCode: 0, stdout: `${depth === 16 ? 1 : depth}|${depth}|${depth}|0${ping ? "" : `|${depth}|0|0|0|True`}`, stderr: "" });
    expect(files.get(path)).toEqual(original);
    expect(await readFuseFile(filesystem, path)).toEqual(original);
});

for (const mode of ["map", "retained", "sync"] as const)
it.each([
    { operations: ["-strip"], expected: "8" },
    { operations: ["-negate"], expected: "8" },
    { operations: ["-evaluate", "set", "0"], expected: "1" },
    { operations: ["-colors", "2"], expected: "1" },
])(`${mode}: grayscale precision follows $operations`, async ({ operations, expected }) => {
    const bytes = new Uint8Array(Buffer.from(inputs[3][1], "base64")), path = "/input.png";
    const files = new Map([[path, bytes]]), filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, path, bytes);
    const args = [path, ...operations, "-format", "%[bit-depth]", "info:"];
    const result = mode === "sync" ? runMagickCliSync(args, files)
        : await runMagickCli(args, mode === "retained" ? { filesystem:filesystem, cwd: "/" } : files);
    expect(result).toEqual({ exitCode: 0, stdout: expected, stderr: "" });
});
