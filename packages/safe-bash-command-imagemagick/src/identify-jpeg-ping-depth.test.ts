import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createIdentifyCommand, createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";
import statisticsFixtures from "./identify-jpeg-ping-fixtures.json" with { type: "json" };
import cmyk from "./identify-jpeg-ping-cmyk-fixture.json" with { type: "json" };

const fixtures = [...statisticsFixtures, { name: "cmyk", ...cmyk }].map(({ name, base64 }) => ({
    name, base64,
    ping: `8|${name === "gray" ? 8 : 1}|${name === "rgb" ? "sRGB" : name === "gray" ? "Gray" : "CMYK"}`,
    full: `8|8|${name === "rgb" ? "sRGB" : name === "gray" ? "Gray" : "CMYK"}`
}));

// ImageMagick www/image/logo.jpg at a2f899788762a57a6a1ff8855c822ce373eb2348
// and its grayscale and CMYK derivatives. Expected depths: ImageMagick 7.1.2-32 Q16-HDRI.
for (const mode of ["magick", "identify", "buffered", "retained", "sync"] as const)
for (const options of [["-ping"], [], ["-ping", "+ping"]])
for (const depths of [[], ["-depth", "4"], ["-depth", "16"], ["-depth", "9"], ["-depth", "4", "+depth"], ["-depth", "4", "-depth", "16"]])
it.each(fixtures)(`${mode} JPEG depths ${options} ${depths}: $name`, async ({ name, base64, ping, full }) => {
    const bytes = new Uint8Array(Buffer.from(base64, "base64")), original = bytes.slice();
    const path = "/input.jpg", files = new Map([[path, bytes]]), filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, path, bytes);
    const multiple = depths.length === 4 && depths[2] === "-depth";
    const args = [...options, ...(multiple ? depths.slice(0, 2) : depths), "-format", "%z|%[bit-depth]|%[colorspace]" + (name === "cmyk" ? "" : "|%[mean]"), path];
    if (multiple) args.push(...depths.slice(2), path);
    let result;
    if (mode === "magick" || mode === "identify") {
        const command = mode === "magick" ? createMagickCommand() : createIdentifyCommand();
        const argumentValues = createCommandArguments(mode === "magick" ? ["identify", ...args] : args);
        let stdout = "", stderr = "";
        const status = await command.execute({
            command: command.name, args: argumentValues.args, argumentValues, fs: filesystem, cwd: "/", env: {},
            signal: new AbortController().signal, stdin: (async function* () {})(),
            stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
            stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
        });
        result = { ...status, stdout, stderr };
    } else result = mode === "sync" ? runMagickCliSync(["identify", ...args], files)
        : await runMagickCli(["identify", ...args], mode === "buffered" ? files : { filesystem:filesystem, cwd: "/" });
    const expected = (options.length === 1 ? ping : full).split("|");
    if (depths.length) {
        expected[0] = depths.length === 2 ? depths[1]! : "16";
        expected[1] = expected[1] === "1" ? "1" : depths[1] === "16" ? "8" : depths[1]!;
    }
    if (name !== "cmyk") expected.push(options.length === 1 ? "0" : name === "rgb"
        ? depths[1] === "4" ? "56572.1" : depths[1] === "9" ? "56508.7" : "56509.4"
        : depths[1] === "4" ? "55636" : depths[1] === "9" ? "55572.7" : "55575.1");
    expect(result).toEqual({ exitCode: 0, stderr: "", stdout: (multiple ? ["4", ...expected.slice(1)].join("|") : "") + expected.join("|") });
    expect(files.get(path)).toEqual(original);
    expect(await readFuseFile(filesystem, path)).toEqual(original);
    expect((await readFuseDirectory(filesystem, "/")).map(entry => ({ name: new TextDecoder().decode(entry.name), type: entry.type })).sort((a, b) => a.name.localeCompare(b.name))).toEqual([{ name: "input.jpg", type: "file" }]);
    expect([...files.keys()]).toEqual([path]);
});

for (const mode of ["buffered", "retained", "sync"] as const)
it(`${mode} JPEG summary and verbose depth follow read settings`, async () => {
    const bytes = new Uint8Array(Buffer.from(statisticsFixtures.find(fixture => fixture.name === "gray")!.base64, "base64"));
    const files = new Map([["/gray.jpg", bytes]]), filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/gray.jpg", bytes);
    for (const verbose of [false, true]) {
        const args = ["identify", "-depth", "4", "+depth", ...(verbose ? ["-verbose"] : []), "/gray.jpg"];
        const result = mode === "sync" ? runMagickCliSync(args, files)
            : await runMagickCli(args, mode === "buffered" ? files : { filesystem:filesystem, cwd: "/" });
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        expect(result.stdout).toContain(verbose ? "  Depth: 16/4-bit" : "16-bit");
    }
    expect((await readFuseDirectory(filesystem, "/")).map(entry => ({ name: new TextDecoder().decode(entry.name), type: entry.type })).sort((a, b) => a.name.localeCompare(b.name))).toEqual([{ name: "gray.jpg", type: "file" }]);
});

// Native Q16-HDRI ping extrema depend on every depth setting before each input.
for (const mode of ["magick", "identify", "buffered", "retained", "sync"] as const)
for (const { settings, depth, grayDepth, rgbExtrema } of [
    { settings: [], depth: 8, grayDepth: 8, rgbExtrema: true },
    { settings: ["-depth", "4"], depth: 4, grayDepth: 4, rgbExtrema: false },
    { settings: ["-depth", "8"], depth: 8, grayDepth: 8, rgbExtrema: false },
    { settings: ["-depth", "16"], depth: 16, grayDepth: 8, rgbExtrema: true },
    { settings: ["+depth"], depth: 16, grayDepth: 8, rgbExtrema: true },
    { settings: ["-depth", "4", "-depth", "8"], depth: 8, grayDepth: 4, rgbExtrema: false },
    { settings: ["-depth", "4", "+depth"], depth: 16, grayDepth: 4, rgbExtrema: false }
])
it.each(fixtures)(`${mode} JPEG ping extrema ${settings}: $name`, async ({ name, base64 }) => {
    const bytes = new Uint8Array(Buffer.from(base64, "base64")), original = bytes.slice();
    const path = "/input.jpg", files = new Map([[path, bytes]]), filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, path, bytes);
    const args = ["-ping", ...settings, "-precision", "8", "-format",
        "%z|%[bit-depth]|%[min]|%[minima]|%[max]|%[maxima]|%[mean]|%[standard-deviation]\n",
        path, "-depth", "4", path];
    let result;
    if (mode === "magick" || mode === "identify") {
        const command = mode === "magick" ? createMagickCommand() : createIdentifyCommand();
        const argumentValues = createCommandArguments(mode === "magick" ? ["identify", ...args] : args);
        let stdout = "", stderr = "";
        const status = await command.execute({
            command: command.name, args: argumentValues.args, argumentValues, fs: filesystem, cwd: "/", env: {},
            signal: new AbortController().signal, stdin: (async function* () {})(),
            stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
            stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
        });
        result = { ...status, stdout, stderr };
    } else result = mode === "sync" ? runMagickCliSync(["identify", ...args], files)
        : await runMagickCli(["identify", ...args], mode === "buffered" ? files : { filesystem:filesystem, cwd: "/" });
    const extrema = name === "rgb" && rgbExtrema
        ? "1.7976931e+308|1.7976931e+308|-1.7976931e+308|-1.7976931e+308"
        : "0|0|0|0";
    expect(result).toEqual({ exitCode: 0, stderr: "", stdout:
        `${depth}|${name === "gray" ? grayDepth : 1}|${extrema}|0|0\n` +
        `4|${name === "gray" ? 4 : 1}|0|0|0|0|0|0\n` });
    expect(files.get(path)).toEqual(original);
    expect(await readFuseFile(filesystem, path)).toEqual(original);
    expect((await readFuseDirectory(filesystem, "/")).map(entry => ({ name: new TextDecoder().decode(entry.name), type: entry.type })).sort((a, b) => a.name.localeCompare(b.name))).toEqual([{ name: "input.jpg", type: "file" }]);
    expect([...files.keys()]).toEqual([path]);
});
