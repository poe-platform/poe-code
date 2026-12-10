import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createConvertCommand, runConvertCli } from "./index.js";

// Expected bytes checked against ImageMagick 7 Mode, including lowest-value ties.
const fixtures = [
    { name: "center impulse", width: 3, geometry: "3x3", values: [0, 0, 0, 0, 255, 0, 0, 0, 0], expected: Array<number>(9).fill(0) },
    { name: "tied frequencies", width: 3, geometry: "3x3", values: [80, 20, 160, 80, 20, 160, 80, 20, 160], expected: [80, 20, 160, 80, 20, 160, 80, 20, 160] },
    { name: "repeated tied values", width: 5, geometry: "5x1", values: [160, 160, 80, 80, 20], expected: [160, 160, 80, 20, 20] },
    { name: "even window", width: 3, geometry: "2x1", values: [80, 20, 160], expected: [80, 20, 20] },
];
for (const mode of ["command", "buffered", "retained"] as const)
for (const fixture of fixtures)
it(`computes Mode: ${fixture.name} (${mode})`, async () => {
    const pixels = new Uint8Array(fixture.values.flatMap(value => [value, value, value, 255]));
    const input = await sharp(pixels, { raw: { width: fixture.width, height: fixture.values.length / fixture.width, channels: 4 } }).png().toBuffer();
    const files = new Map([["/in.png", input]]), fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.png", input);
    const args = ["/in.png", "-statistic", "Mode", fixture.geometry, "/out.png"];
    const stderr: string[] = [];
    const result = mode === "command" ? await createConvertCommand().execute({
        command: "convert", args: createCommandArguments(args).args, cwd: "/", env: {}, fs:fs,
        stdin: (async function* () {})(), signal: new AbortController().signal,
        stdout: { write: async () => {} }, stderr: { write: async chunk => { stderr.push(String(chunk)); } },
    }) : await runConvertCli(args, mode === "retained" ? { filesystem: fs, cwd: "/" } : files);
    expect(result).toMatchObject({ exitCode: 0 });
    expect(stderr).toEqual([]);
    const output = decodeImage(mode === "buffered" ? files.get("/out.png")! : await readFuseFile(fs, "/out.png"));
    expect([...output.data]).toEqual(fixture.expected.flatMap(value => [value, value, value, 255]));
});
