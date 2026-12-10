import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createConvertCommand, createMagickCommand, createMogrifyCommand, runMagickCli, runMagickCliSync } from "./index.js";

for (const mode of ["buffered", "sync", "retained", "magick", "convert"] as const) {
    it.each([
        { input: "xc:#123456", operations: ["-matte"], hex: "123456ff" },
        { input: "xc:#12345680", operations: ["-matte"], hex: "12345680" },
        { input: "xc:#12345680", operations: ["+matte"], hex: "123456ff" },
        { input: "xc:#12345680", operations: ["+matte", "-matte"], hex: "123456ff" },
        { input: "xc:#12345680", operations: ["-alpha", "Discrete", "-matte"], hex: "123456ff" },
        { input: "xc:#12345680", operations: ["-quiet", "-matte"], hex: "12345680" },
    ])(`${mode}: $input $operations preserves alpha semantics and warns`, async ({ input, operations, hex }) => {
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        const args = [input, ...operations, "-depth", "8", "rgba:-"];
        const stdout: number[] = [];
        let stderr = "";
        const result = mode === "magick" || mode === "convert" ? {
            ...await (mode === "magick" ? createMagickCommand() : createConvertCommand()).execute({
                command: mode, args: createCommandArguments(args).args, cwd: "/", env: {}, fs:fs,
                signal: new AbortController().signal, stdin: (async function* () {})(),
                stdout: { async write(bytes) { stdout.push(...bytes); } },
                stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
            }), stdoutBytes: Uint8Array.from(stdout), stderr,
        } : mode === "sync" ? runMagickCliSync(args, new Map())
            : await runMagickCli(args, mode === "buffered" ? new Map() : { filesystem: fs, cwd: "/" });
        expect(result.exitCode).toBe(0);
        expect(Buffer.from(result.stdoutBytes ?? []).toString("hex")).toBe(hex);
        expect(result.stderr).toBe(operations.includes("-quiet") ? "" : args.flatMap((option, index) =>
            option === "-matte" || option === "+matte"
                ? [`magick: option has been replaced '${option}', use "-alpha ${option === "-matte" ? "Set" : "Off"}" at CLI arg ${index + 1}\n`]
                : []).join(""));
    });

    if (mode !== "magick" && mode !== "convert") it.each(["-matte", "+matte"])(`${mode}: %s requires a current image`, async option => {
        const args = [option, "xc:red", "info:"];
        const fixtureFs1 = createMemoryFuseFileSystem();
        onTestFinished(() => fixtureFs1.destroy());
        const result = mode === "sync" ? runMagickCliSync(args, new Map())
            : await runMagickCli(args, mode === "buffered" ? new Map() : { filesystem: (fixtureFs1), cwd: "/" });
        expect(result).toMatchObject({ exitCode: 1, stdout: "", stderr: `magick: no images found for operation '${option}'\n` });
    });
}

it.each(["magick", "convert", "mogrify", "magick convert", "magick mogrify"])("%s writes transparent perspective output with -matte", async command => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const input = await runMagickCli(["-size", "70x46", "xc:#123456", "/in.png"], { filesystem: fs, cwd: "/" });
    expect(input.exitCode).toBe(0);
    const operations = ["-matte", "-virtual-pixel", "transparent", "-distort", "Perspective", "0,0 0,0  0,45 10,45  69,45 60,45  69,0 69,0"];
    const mogrify = command.endsWith("mogrify");
    const args = [...command.split(" ").slice(1), ...(mogrify ? [...operations, "/in.png"] : ["/in.png", ...operations, "/out.png"])];
    let stderr = "";
    const result = await (command === "mogrify" ? createMogrifyCommand() : command === "convert" ? createConvertCommand() : createMagickCommand()).execute({
        command: command.split(" ")[0]!, args: createCommandArguments(args).args, cwd: "/", env: {}, fs:fs,
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    expect(result.exitCode).toBe(0);
    expect(stderr).toContain("option has been replaced '-matte', use \"-alpha Set\"");
    const image = decodeImage(await readFuseFile(fs, mogrify ? "/in.png" : "/out.png"));
    expect([image.width, image.height, image.hasAlpha]).toEqual([70, 46, true]);
    expect([...image.data.slice(45 * 70 * 4, 45 * 70 * 4 + 4)]).toEqual([0, 0, 0, 0]);
});

it.each(["mogrify", "magick mogrify"])("%s removes alpha in place with +matte", async command => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await runMagickCli(["xc:#12345680", "/in.png"], { filesystem: fs, cwd: "/" });
    const args = [...command.split(" ").slice(1), "+matte", "/in.png"];
    const result = await (command === "mogrify" ? createMogrifyCommand() : createMagickCommand()).execute({
        command: command.split(" ")[0]!, args: createCommandArguments(args).args, cwd: "/", env: {}, fs:fs,
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write() {} }, stderr: { async write() {} },
    });
    expect(result.exitCode).toBe(0);
    const image = decodeImage(await readFuseFile(fs, "/in.png"));
    expect(image.hasAlpha).toBe(false);
    expect([...image.data]).toEqual([0x12, 0x34, 0x56, 255]);
});
