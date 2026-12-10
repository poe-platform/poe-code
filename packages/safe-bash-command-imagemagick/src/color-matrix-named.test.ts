import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand } from "./index.js";

const pixels = [200, 21, 62, 128, 15, 99, 51, 255, 0, 0, 0, 200];

// Native ImageMagick 7.1.2-35 Q16-HDRI, two pixels of big-endian RGBA16.
it.each([
    { kernel: "Square:2x0.25", expected: "47c847c847c847c885c585c585c585c5" },
    { kernel: "Square:2x0", expected: "00000000000000000000000000000000" },
    { kernel: "Square:1x0.5", expected: "5757575757577070a3a3a3a3a3a3cfcf" },
    { kernel: "Square:2x1", expected: "ffffffffffffffffffffffffffffffff" },
    { kernel: "Square:2", expected: "ffffffffffffffffffffffffffffffff" }
])("magick applies the $kernel weight through the command API", async ({ kernel, expected }) => {
    const args = createCommandArguments([
        "xc:#173e5970", "xc:#b56829cf", "+append", "-color-matrix", kernel,
        "-depth", "16", "-endian", "MSB", "rgba:-"
    ]);
    const chunks: Uint8Array[] = [];
    let stderr = "";
    const fixtureFs1 = createMemoryFuseFileSystem();
    onTestFinished(() => fixtureFs1.destroy());
    const result = await createMagickCommand().execute({
        command: "magick", args: args.args, argumentValues: args, cwd: "/", env: {}, fs: (fixtureFs1),
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write(bytes) { chunks.push(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    expect(result.exitCode, stderr).toBe(0);
    expect(stderr).toBe("");
    expect(Buffer.concat(chunks).toString("hex")).toBe(expected);
});

// Native Square radii at or below one use a 3x3 kernel, preserving alpha.
it.each([
    { radius: -3, expected: "60606080" },
    { radius: -2, expected: "60606080" },
    { radius: -1, expected: "60606080" },
    { radius: 0, expected: "60606080" },
    { radius: 1, expected: "60606080" },
    { radius: 2, expected: "e0e0e0e0" },
    { radius: 3, expected: "ffffffff" }
])("magick matches native Square:$radius RGBA bytes", async ({ radius, expected }) => {
    const args = createCommandArguments(["xc:#10203080", "-color-matrix", `Square:${radius}`, "-depth", "8", "rgba:-"]);
    const chunks: Uint8Array[] = [];
    let stderr = "";
    const fixtureFs2 = createMemoryFuseFileSystem();
    onTestFinished(() => fixtureFs2.destroy());
    const result = await createMagickCommand().execute({
        command: "magick", args: args.args, argumentValues: args, cwd: "/", env: {}, fs: (fixtureFs2),
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write(bytes) { chunks.push(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    expect(result.exitCode).toBe(0);
    expect(stderr).toBe("");
    expect(Buffer.concat(chunks).toString("hex")).toBe(expected);
});

// Reference samples decoded from native ImageMagick's PNG32 output.
it.each([
    { kernel: "Sobel", expected: [138, 255, 138, 128, 0, 0, 0, 255, 0, 0, 0, 200] },
    { kernel: "Unity", expected: pixels },
    { kernel: "Unity:", expected: pixels },
    { kernel: "Unity:0", expected: [0, 21, 62, 128, 0, 99, 51, 255, 0, 0, 0, 200] },
    { kernel: "Unity:1", expected: pixels },
    { kernel: "Unity:2", expected: [255, 21, 62, 128, 30, 99, 51, 255, 0, 0, 0, 200] },
    { kernel: "Square:1", expected: [255, 255, 255, 128, 165, 165, 165, 255, 0, 0, 0, 200] },
    { kernel: "1 0 0 0 1 0 0 0 1", expected: pixels }
])("magick applies the $kernel color matrix through the command API", async ({ kernel, expected }) => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.png", await sharp(Uint8Array.from(pixels), {
        raw: { width: 3, height: 1, channels: 4 }
    }).png().toBuffer());
    const args = createCommandArguments(["in.png", "-color-matrix", kernel, "PNG32:out.png"]);
    const result = await createMagickCommand().execute({
        command: "magick", args: args.args, argumentValues: args, cwd: "/", env: {}, fs:fs,
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write() {} }, stderr: { async write() {} }
    });
    expect(result.exitCode).toBe(0);
    expect([...decodeImage(await readFuseFile(fs, "/out.png")).data]).toEqual(expected);
});
