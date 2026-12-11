import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { runIdentifyCliSync, runMagickCli, runMagickCliSync } from "./index.js";

// Native PNGs with identical black samples: fractional alpha, binary alpha,
// opaque gray, and RGBA. ImageMagick classifies the decoder's type, not just pixels.
const inputs = [
    { name: "gray-transparent-key", base64: "iVBORw0KGgoAAAANSUhEUgAAAAMAAAABCAAAAAA+i0toAAAAAnRSTlMAAHaTzTgAAAAMSURBVAjXY2BgYAAAAAQAASc0JwoAAAAASUVORK5CYII=", full: "Bilevel", ping: "Grayscale" },
    { name: "binary-alpha", base64: "iVBORw0KGgoAAAANSUhEUgAAAAMAAAABCAQAAACx6dw/AAAAD0lEQVQI12NgYGBgYPgPAAEGAQCl7/KiAAAAAElFTkSuQmCC", full: "GrayscaleAlpha", ping: "Grayscale" },
    { name: "gray-alpha", base64: "iVBORw0KGgoAAAANSUhEUgAAAAMAAAABCAQAAACx6dw/AAAAD0lEQVQI12NgYGBoYPgPAAKGAYAAD2f0AAAAAElFTkSuQmCC", full: "GrayscaleAlpha", ping: "Grayscale" },
    { name: "gray", base64: "iVBORw0KGgoAAAANSUhEUgAAAAMAAAABCAAAAAA+i0toAAAADElEQVQI12NgYGAAAAAEAAEnNCcKAAAAAElFTkSuQmCC", full: "Grayscale", ping: "Grayscale" },
    { name: "rgba", base64: "iVBORw0KGgoAAAANSUhEUgAAAAMAAAABCAYAAAAb4BS0AAAAEElEQVQI12NggIAGBgaG/wADjAGAcgQPSAAAAABJRU5ErkJggg==", full: "Bilevel", ping: "TrueColorAlpha" },
];

for (const inspection of ["identify", "ping", "verbose", "info"] as const)
it.each(inputs)(`sync ${inspection}: $name PNG type`, async ({ base64, full, ping }) => {
    const bytes = new Uint8Array(Buffer.from(base64, "base64")), path = "/input.png";
    const files = new Map<string, Uint8Array>([[path, bytes]]), filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, path, bytes);
    const args = inspection === "info" ? [path, "-format", "%[type]", "info:"]
        : [...(inspection === "ping" ? ["-ping"] : []), ...(inspection === "verbose" ? ["-verbose"] : ["-format", "%[type]"]), path];
    const magick = inspection === "info";

    const result = (magick ? runMagickCliSync : runIdentifyCliSync)(args, files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const output = result.stdout;
    if (inspection === "verbose") expect(output).toContain(`Type: ${full}\n`);
    else expect(output).toBe(inspection === "ping" ? ping : full);
    expect(files.get(path)).toEqual(bytes);
    expect(await readFuseFile(filesystem, path)).toEqual(bytes);
});

for (const retained of [false, true])
it.each([
    { operations: ["-alpha", "off"], expected: "Bilevel" },
    { operations: ["-type", "Bilevel"], expected: "Bilevel" },
    { operations: ["-type", "Grayscale"], expected: "Grayscale" },
    { operations: ["-colorspace", "Gray"], expected: "GrayscaleAlpha" },
    { operations: ["-strip"], expected: "GrayscaleAlpha" },
    { operations: ["-alpha", "opaque"], expected: "GrayscaleAlpha" },
    { operations: ["-negate"], expected: "GrayscaleAlpha" },
])(`PNG type follows operations (retained=${retained}): $operations`, async ({ operations, expected }) => {
    const bytes = new Uint8Array(Buffer.from(inputs.find(input => input.name === "gray-alpha")!.base64, "base64"));
    const files = new Map([["/input.png", bytes]]), filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/input.png", bytes);
    expect(await runMagickCli(["/input.png", ...operations, "-format", "%[type]", "info:"],
        retained ? { filesystem:filesystem, cwd: "/" } : files)).toEqual({ exitCode: 0, stdout: expected, stderr: "" });
});

it.each([
    { name: "gray-alpha", type: undefined, expected: "Grayscale", pixels: "0080ff" },
    { name: "binary-alpha", type: undefined, expected: "Bilevel", pixels: "0000ff" },
    { name: "gray-alpha", type: "GrayscaleAlpha", expected: "GrayscaleAlpha", pixels: "0080ff" },
    { name: "gray-alpha", type: "Grayscale", expected: "Grayscale", pixels: "ffffff" },
])(`sync: extracts $name PNG with explicit type $type`, async ({ name, type, expected, pixels }) => {
    const bytes = new Uint8Array(Buffer.from(inputs.find(input => input.name === name)!.base64, "base64"));
    const original = bytes.slice();
    const files = new Map([["/input.png", bytes]]), filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/input.png", bytes);
    const argv = ["/input.png", ...(type ? ["-type", type] : []), "-alpha", "extract",
        "-depth", "8", "-write", "gray:/mask", "-format", "%[type]|%[channels]|%[opaque]|%z|%[colorspace]", "info:"];

    const result = runMagickCliSync(argv, files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toBe(`${expected}|gray  1.0|True|8|Gray`);
    const mask = files.get("/mask")!;
    expect(Buffer.from(mask).toString("hex")).toBe(pixels);
    expect(files.get("/input.png")).toEqual(original);
    expect(await readFuseFile(filesystem, "/input.png")).toEqual(original);
});
