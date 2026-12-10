import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI references, including Lab padding.
for (const mode of ["command", "filesystem", "map", "sync"] as const)
for (const direction of ["-append", "+append"])
for (const space of ["RGB", "HSL", "Lab", "sRGB"])
for (const single of [false, true])
it(`${mode}: ${direction} preserves ${space} (${single ? "single" : "multiple"} frames)`, async () => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const files = new Map<string, Uint8Array>();
    const source = ["-size", "2x1", "xc:#2060b080", ...(single ? [] : ["-size", "1x2", "xc:#c04020ed"]), "-colorspace", space, direction];
    for (const info of [true, false]) {
        await writeFuseFile(fs, "/out", new TextEncoder().encode("KEEP"));
        files.set("/out", new TextEncoder().encode("KEEP"));
        const args = [...source, ...(info ? ["-format", "%[colorspace] %[channels]", "info:/out"] : ["-colorspace", "sRGB", "-depth", "8", "rgba:/out"])];
        let stderr = "";
        const result = mode === "command" ? await createMagickCommand().execute({
            command: "magick", args: createCommandArguments(args).args, fs:fs, cwd: "/", env: {},
            signal: new AbortController().signal, stdin: (async function* () {})(),
            stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        }) : mode === "sync" ? runMagickCliSync(args, files)
            : await runMagickCli(args, mode === "map" ? files : { filesystem: fs, cwd: "/" });
        expect(result.exitCode).toBe(0);
        expect(stderr).toBe("");
        const output = mode === "map" || mode === "sync" ? files.get("/out")! : await readFuseFile(fs, "/out");
        const padding = space === "Lab" ? "ff5a00ff" : "ffffffff";
        expect(info ? new TextDecoder().decode(output) : Buffer.from(output).toString("hex")).toBe(info
            ? `${space === "Lab" ? "CIELab" : space} ${space === "Lab" ? "cielab" : space.toLowerCase()}a 4.0`
            : single ? "2060b0802060b080" : direction === "-append"
                ? `2060b0802060b080c04020ed${padding}c04020ed${padding}`
                : `2060b0802060b080c04020ed${padding}${padding}c04020ed`);
    }
});

// Native ImageMagick copies channel values and uses sRGB for mixed working spaces.
for (const mode of ["command", "filesystem", "map", "sync"] as const)
for (const direction of ["-append", "+append"])
it.each([
    { first: "Lab", second: "sRGB", color: "69b34780", other: "30905040", padding: "ffffffff", space: "sRGB srgba" },
    { first: "HSL", second: "sRGB", color: "bf818080", other: "30905040", padding: "ffffffff", space: "sRGB srgba" },
    { first: "RGB", second: "sRGB", color: "370d8680", other: "30905040", padding: "ffffffff", space: "sRGB srgba" },
    { first: "Lab", second: "Lab", color: "8040c080", other: "30905040", padding: "ff5a00ff", space: "CIELab cielaba" },
    { first: "sRGB", second: "Lab", color: "8040c080", other: "87559a40", padding: "ffffffff", space: "sRGB srgba" },
])(`${mode}: ${direction} $first followed by $second`, async ({ first, second, color, other, padding, space }) => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const files = new Map<string, Uint8Array>();
    const source = [
        "(", "-size", "2x3", "xc:#8040c080", "-colorspace", first, ")",
        "(", "-size", "3x2", "xc:#30905040", "-colorspace", second, ")", direction
    ];
    for (const info of [true, false]) {
        await writeFuseFile(fs, "/out", new TextEncoder().encode("KEEP"));
        files.set("/out", new TextEncoder().encode("KEEP"));
        const args = [...source, ...(info ? ["-format", "%wx%h %g %[colorspace] %[channels];", "info:/out"] : ["-colorspace", "sRGB", "-depth", "8", "rgba:/out"])];
        const argumentValues = createCommandArguments(args);
        let stderr = "";
        const result = mode === "command" ? await createMagickCommand().execute({
            command: "magick", args: argumentValues.args, argumentValues, fs:fs, cwd: "/", env: {},
            signal: new AbortController().signal, stdin: (async function* () {})(),
            stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        }) : mode === "sync" ? runMagickCliSync(args, files)
            : await runMagickCli(args, mode === "map" ? files : { filesystem: fs, cwd: "/" });
        expect(result.exitCode).toBe(0);
        expect("stderr" in result ? result.stderr : stderr).toBe("");
        const output = mode === "map" || mode === "sync" ? files.get("/out")! : await readFuseFile(fs, "/out");
        expect(info ? new TextDecoder().decode(output) : Buffer.from(output).toString("hex")).toBe(info
            ? `${direction === "-append" ? "3x5" : "5x3"} 2x3+0+0 ${space} 4.0;`
            : direction === "-append" ? (color.repeat(2) + padding).repeat(3) + other.repeat(6)
                : (color.repeat(2) + other.repeat(3)).repeat(2) + color.repeat(2) + padding.repeat(3));
    }
});

// Native ImageMagick 7.1.2-35 Q16-HDRI copies mixed grayscale samples into sRGB.
for (const mode of ["command", "filesystem", "map", "sync"] as const)
for (const direction of ["-append", "+append"])
for (const info of [true, false])
it.each([
    { first: "LinearGray", second: "Gray", metadata: "sRGB|srgba 4.0", hex: "212121808a8a8ac0" },
    { first: "Gray", second: "LinearGray", metadata: "sRGB|srgba 4.0", hex: "52525280494949c0" },
    { first: "Gray", second: "Gray", metadata: "Gray|graya 2.0", hex: "525252808a8a8ac0" },
    { first: "LinearGray", second: "LinearGray", metadata: "LinearGray|lineargraya 2.0", hex: "65656580929292c0" },
])(`${mode}: ${direction} grayscale $first/$second (info=${info})`, async ({ first, second, metadata, hex }) => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const files = new Map<string, Uint8Array>();
    const argv = ["(", "xc:#b2346680", "-colorspace", first, ")",
        "(", "xc:#34a295c0", "-colorspace", second, ")", direction,
        ...(info ? ["-format", "%[colorspace]|%[channels]", "info:/out"] : ["-colorspace", "sRGB", "-depth", "8", "rgba:/out"])];
    const args = createCommandArguments(argv);
    let stderr = "";
    const result = mode === "command" ? await createMagickCommand().execute({
        command: "magick", args: args.args, argumentValues: args, fs:fs, cwd: "/", env: {},
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    }) : mode === "sync" ? runMagickCliSync(argv, files)
        : await runMagickCli(argv, mode === "map" ? files : { filesystem: fs, cwd: "/" });
    expect(result.exitCode).toBe(0);
    expect("stderr" in result ? result.stderr : stderr).toBe("");
    const output = mode === "map" || mode === "sync" ? files.get("/out")! : await readFuseFile(fs, "/out");
    expect(info ? new TextDecoder().decode(output) : Buffer.from(output).toString("hex")).toBe(info ? metadata : hex);
});
