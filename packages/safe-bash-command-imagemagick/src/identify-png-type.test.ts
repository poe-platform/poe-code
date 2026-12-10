import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createIdentifyCommand, createMagickCommand, runIdentifyCli, runIdentifyCliSync, runMagickCli, runMagickCliSync } from "./index.js";

// Native PNGs with identical black samples: fractional alpha, binary alpha,
// opaque gray, and RGBA. ImageMagick classifies the decoder's type, not just pixels.
const inputs = [
    { name: "gray-transparent-key", base64: "iVBORw0KGgoAAAANSUhEUgAAAAMAAAABCAAAAAA+i0toAAAAAnRSTlMAAHaTzTgAAAAMSURBVAjXY2BgYAAAAAQAASc0JwoAAAAASUVORK5CYII=", full: "Bilevel", ping: "Grayscale" },
    { name: "binary-alpha", base64: "iVBORw0KGgoAAAANSUhEUgAAAAMAAAABCAQAAACx6dw/AAAAD0lEQVQI12NgYGBgYPgPAAEGAQCl7/KiAAAAAElFTkSuQmCC", full: "GrayscaleAlpha", ping: "Grayscale" },
    { name: "gray-alpha", base64: "iVBORw0KGgoAAAANSUhEUgAAAAMAAAABCAQAAACx6dw/AAAAD0lEQVQI12NgYGBoYPgPAAKGAYAAD2f0AAAAAElFTkSuQmCC", full: "GrayscaleAlpha", ping: "Grayscale" },
    { name: "gray", base64: "iVBORw0KGgoAAAANSUhEUgAAAAMAAAABCAAAAAA+i0toAAAADElEQVQI12NgYGAAAAAEAAEnNCcKAAAAAElFTkSuQmCC", full: "Grayscale", ping: "Grayscale" },
    { name: "rgba", base64: "iVBORw0KGgoAAAANSUhEUgAAAAMAAAABCAYAAAAb4BS0AAAAEElEQVQI12NggIAGBgaG/wADjAGAcgQPSAAAAABJRU5ErkJggg==", full: "Bilevel", ping: "TrueColorAlpha" },
];
for (const mode of ["command", "buffered", "retained", "sync"] as const)
for (const inspection of ["identify", "ping", "verbose", "info"] as const)
it.each(inputs)(`${mode} ${inspection}: $name PNG type`, async ({ base64, full, ping }) => {
    const bytes = new Uint8Array(Buffer.from(base64, "base64")), path = "/input.png";
    const files = new Map<string, Uint8Array>([[path, bytes]]), filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, path, bytes);
    const args = inspection === "info" ? [path, "-format", "%[type]", "info:"]
        : [...(inspection === "ping" ? ["-ping"] : []), ...(inspection === "verbose" ? ["-verbose"] : ["-format", "%[type]"]), path];
    const magick = inspection === "info";
    let stdout = "", stderr = "";
    const command = magick ? createMagickCommand() : createIdentifyCommand();
    const argumentValues = createCommandArguments(args);
    const result = mode === "command" ? await command.execute({
        command: command.name, args: argumentValues.args, argumentValues, fs: filesystem, cwd: "/", env: {},
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
    }) : mode === "sync" ? (magick ? runMagickCliSync : runIdentifyCliSync)(args, files)
        : await (magick ? runMagickCli : runIdentifyCli)(args, mode === "retained" ? { filesystem:filesystem, cwd: "/" } : files);
    expect(result.exitCode).toBe(0);
    expect("stderr" in result ? result.stderr : stderr).toBe("");
    const output = "stdout" in result ? result.stdout : stdout;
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

for (const mode of ["command", "buffered", "retained", "sync"] as const)
it.each([
    { name: "gray-alpha", type: undefined, expected: "Grayscale", pixels: "0080ff" },
    { name: "binary-alpha", type: undefined, expected: "Bilevel", pixels: "0000ff" },
    { name: "gray-alpha", type: "GrayscaleAlpha", expected: "GrayscaleAlpha", pixels: "0080ff" },
    { name: "gray-alpha", type: "Grayscale", expected: "Grayscale", pixels: "ffffff" },
])(`${mode}: extracts $name PNG with explicit type $type`, async ({ name, type, expected, pixels }) => {
    const bytes = new Uint8Array(Buffer.from(inputs.find(input => input.name === name)!.base64, "base64"));
    const original = bytes.slice();
    const files = new Map([["/input.png", bytes]]), filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/input.png", bytes);
    const argv = ["/input.png", ...(type ? ["-type", type] : []), "-alpha", "extract",
        "-depth", "8", "-write", "gray:/mask", "-format", "%[type]|%[channels]|%[opaque]|%z|%[colorspace]", "info:"];
    const argumentValues = createCommandArguments(argv);
    let stdout = "", stderr = "";
    const result = mode === "command" ? await createMagickCommand().execute({
        command: "magick", args: argumentValues.args, argumentValues, fs: filesystem, cwd: "/", env: {},
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
    }) : mode === "sync" ? runMagickCliSync(argv, files)
        : await runMagickCli(argv, mode === "retained" ? { filesystem:filesystem, cwd: "/" } : files);
    expect(result.exitCode).toBe(0);
    expect("stderr" in result ? result.stderr : stderr).toBe("");
    expect("stdout" in result ? result.stdout : stdout).toBe(`${expected}|gray  1.0|True|8|Gray`);
    const mask = mode === "command" || mode === "retained" ? await readFuseFile(filesystem, "/mask") : files.get("/mask")!;
    expect(Buffer.from(mask).toString("hex")).toBe(pixels);
    expect(files.get("/input.png")).toEqual(original);
    expect(await readFuseFile(filesystem, "/input.png")).toEqual(original);
});
