import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

// RGBA16 samples from ImageMagick 7.1.2-35 Q16-HDRI.
for (const mode of ["sync", "map", "retained", "command"] as const) {
    it.each([
        { terms: "0x1,1", expected: [32896, 16448, 8224, 65535] },
        { terms: "+0x1,1", expected: [32896, 16448, 8224, 65535] },
        { terms: "+0X1,1", expected: [32896, 16448, 8224, 65535] },
        { terms: "-0x1,1", after: ["-poly", "-1,1"], expected: [32896, 16448, 8224, 65535] },
        { terms: "-0X1,1", after: ["-poly", "-1,1"], expected: [32896, 16448, 8224, 65535] },
        { terms: "0x2,1", expected: [65535, 32896, 16448, 65535] },
        { terms: "1,1", expected: [32896, 16448, 8224, 65535] },
        { terms: "2,1", expected: [65535, 32896, 16448, 65535] },
        { terms: "0b10,1", expected: undefined },
        { terms: "0x,1", expected: undefined },
        { terms: "0x1g,1", expected: undefined },
        { terms: "+0x,1", expected: undefined },
        { terms: "-0x1g,1", expected: undefined },
        { terms: "+0b10,1", expected: undefined },
        { terms: "-0b10,1", expected: undefined },
    ])(`${mode}: matches hexadecimal polynomial controls $terms`, async ({ terms, expected, after = [] }) => {
        const previous = new TextEncoder().encode("KEEP");
        const files = new Map([["/out.raw", previous]]), fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/out.raw", previous);
        const args = ["-set", "option:coeff", "0.5", "xc:#804020", "xc:#204080",
            "-poly", terms, ...after, "-depth", "16", "-endian", "MSB", "PNG64:/out.raw"];
        const result = mode === "command" ? await createMagickCommand().execute({
            command: "magick", args: createCommandArguments(args).args, cwd: "/", env: {}, fs:fs,
            stdin: (async function* () {})(), signal: new AbortController().signal,
            stdout: { write: async () => {} }, stderr: { write: async () => {} },
        }) : mode === "sync" ? runMagickCliSync(args, files)
            : await runMagickCli(args, mode === "map" ? files : { filesystem: fs, cwd: "/" });
        expect(result, JSON.stringify(result)).toMatchObject({ exitCode: expected ? 0 : 1 });
        const output = mode === "sync" || mode === "map" ? files.get("/out.raw")! : await readFuseFile(fs, "/out.raw");
        if (expected) {
            const image = decodeImage(output);
            expect([image.width, image.height]).toEqual([1, 1]);
            expect([...image.data16!]).toEqual(expected);
        } else expect(output).toEqual(previous);
    });
}

// Native raw RGBA8 results; the offset exposes retained negative samples.
it.each([
    ["+0x1", [205, 109, 141, 255]],
    ["-0x1", [0, 45, 13, 255]],
    ["0x1", [205, 109, 141, 255]],
    ["-1", [0, 45, 13, 255]],
])("command: applies signed hexadecimal coefficient %s before an offset", async (coefficient, expected) => {
    const stdout: number[] = [];
    const fixtureFs1 = createMemoryFuseFileSystem();
    onTestFinished(() => fixtureFs1.destroy());
    const result = await createMagickCommand().execute({
        command: "magick",
        args: createCommandArguments(["xc:#802040", "-poly", `${coefficient},1`,
            "-evaluate", "add", "30%", "-depth", "8", "rgba:-"]).args,
        cwd: "/", env: {}, fs: fixtureFs1,
        stdin: (async function* () {})(), signal: new AbortController().signal,
        stdout: { write: async bytes => { stdout.push(...bytes); } }, stderr: { write: async () => {} },
    });
    expect(result.exitCode).toBe(0);
    expect(stdout).toEqual(expected);
});
