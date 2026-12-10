import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runConvertCli, runConvertCliSync } from "./index.js";
import fixtures from "./morphology-pattern-fixtures.json" with { type: "json" };

// Pixel oracles captured with ImageMagick 7.1.2-35 Q16-HDRI.
for (const fixture of fixtures)
for (const test of fixture.cases)
for (const mode of ["command", "buffered", "retained", "sync"] as const)
it(`matches native ${test.method} ${test.kernel} (${fixture.name}, ${mode})`, async () => {
    const pixels = Buffer.from(fixture.input, "hex");
    const input = await sharp(pixels, { raw: { width: fixture.width, height: fixture.height, channels: 1 } }).png().toBuffer();
    const files = new Map([["/in.png", input]]), fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.png", input);
    const args = ["/in.png", "-morphology", test.method, test.kernel, "/out.png"];
    const result = mode === "command" ? await createMagickCommand().execute({
        command: "magick", args: createCommandArguments(args).args, cwd: "/", env: {}, fs:fs,
        stdin: (async function* () {})(), signal: new AbortController().signal,
        stdout: { write: async () => {} }, stderr: { write: async () => {} },
    }) : mode === "sync" ? runConvertCliSync(args, files)
        : await runConvertCli(args, mode === "retained" ? { filesystem: fs, cwd: "/" } : files);
    expect(result).toMatchObject({ exitCode: 0 });
    const output = decodeImage(mode === "buffered" || mode === "sync" ? files.get("/out.png")! : await readFuseFile(fs, "/out.png"));
    const expected = Uint8Array.from(Array.from(Buffer.from(test.expected, "hex")).flatMap(value => [value, value, value, 255]));
    expect(output.data).toEqual(expected);
});

for (const kernel of ["Unknown", "Skeleton:999", "Peaks:10000", "3x3:0,1", "3x1:0,2,0"])
it(`rejects invalid pattern ${kernel} without replacing output`, async () => {
    const input = await sharp({ create: { width: 3, height: 3, channels: 4, background: "white" } }).png().toBuffer();
    const files = new Map([["/in.png", input], ["/out.png", input]]);
    const result = await runConvertCli(["/in.png", "-morphology", "HitAndMiss", kernel, "/out.png"], files);
    expect(result.exitCode).toBe(1);
    expect(files.get("/out.png")).toEqual(input);
});
