import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast/portable";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

for (const mode of ["buffered", "retained", "sync", "public"] as const)
for (const write of ["final", "null", "valid-png"])
for (const flags of [[], ["-regard-warnings"], ["-quiet", "-regard-warnings"]])
for (const [defines, warning] of [
    [["png:color-type=3", "png:bit-depth=9"], "ignoring invalid defined png:bit-depth =9"],
    [["png:color-type=7"], "ignoring invalid defined png:color-type =7"],
    [["png:color-type=3", "png:bit-depth=1"], "Cannot write image with defined png:bit-depth or png:color-type"],
    [["png:color-type=3", "png:bit-depth=8"], ""]
] as const) {
    it(`preserves PNG output and reports ${defines.join(",")} (${mode}, write=${write}, ${flags})`, async () => {
        const source = Buffer.concat([Buffer.from("P5\n32 1\n255\n"), Buffer.from(Array.from({ length: 32 }, (_, i) => i * 8))]);
        const files = new Map<string, Uint8Array>([["/input.pgm", source]]);
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/input.pgm", source);
        const args = ["/input.pgm", ...flags, ...defines.flatMap(value => ["-define", value]), ...(write === "final" ? ["/output.png"] : ["-write", "/output.png", ...(write === "null" ? ["null:"] : ["-define", "png:color-type=3", "-define", "png:bit-depth=8", "/final.png"])])];
        let stderr = "";
        const argumentValues = createCommandArguments(args);
        const result = mode === "public" ? await createMagickCommand().execute({
            command: "magick", args: argumentValues.args, argumentValues, cwd: "/", env: {}, fs: filesystem,
            signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write() {} },
            stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
        }) : mode === "sync" ? runMagickCliSync(args, files)
            : await runMagickCli(args, mode === "retained" ? { filesystem:filesystem, cwd: "/" } : files);
        if ("stderr" in result) stderr = result.stderr;
        const output = mode === "retained" || mode === "public" ? await readFuseFile(filesystem, "/output.png") : files.get("/output.png")!;
        expect(decodeImage(output).width).toBe(32);
        expect(Array.from(decodeImage(output).data).filter((_, i) => i % 4 === 0)).toEqual(Array.from(source.subarray(source.length - 32)));
        expect(stderr).toBe(warning && !flags.includes("-quiet") ? `magick: ${warning}\n` : "");
        if (write === "valid-png") {
            const final = mode === "retained" || mode === "public" ? await readFuseFile(filesystem, "/final.png") : files.get("/final.png")!;
            expect(decodeImage(final).data).toEqual(decodeImage(output).data);
        }
        expect(result.exitCode).toBe(write === "final" && warning && flags.includes("-regard-warnings") ? 1 : 0);
    });
}

for (const retained of [false, true])
for (const options of [
    ["-define", "png:bit-depth=9", "-define", "png:bit-depth=8"],
    ["-define", "png:bit-depth=9", "+define", "png:bit-depth"],
    ["-define", "png:color-type=7", "-define", "png:color-type=3"]
]) it(`validates definitions at write time (${retained}, ${options})`, async () => {
    const fixtureFs1 = createMemoryFuseFileSystem();
    onTestFinished(() => fixtureFs1.destroy());
    const result = await runMagickCli(["xc:red", "-regard-warnings", ...options, "png:-"], retained ? { filesystem: (fixtureFs1), cwd: "/" } : new Map());
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    expect(decodeImage(result.stdoutBytes!).width).toBe(1);
});

for (const retained of [false, true]) it(`ignores PNG definitions for other output formats (${retained})`, async () => {
    const fixtureFs2 = createMemoryFuseFileSystem();
    onTestFinished(() => fixtureFs2.destroy());
    const result = await runMagickCli(["xc:red", "-regard-warnings", "-define", "png:bit-depth=9", "-define", "png:color-type=7", "ppm:-"], retained ? { filesystem: (fixtureFs2), cwd: "/" } : new Map());
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
});
