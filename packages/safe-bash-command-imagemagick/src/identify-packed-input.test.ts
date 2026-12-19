import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createIdentifyCommand, createMagickCommand, runIdentifyCli, runIdentifyCliSync } from "./index.js";

// Recorded ImageMagick 7.1.2-37 Q8 results for 8x4, depth 8.
const coders = [
    ...["r", "g", "b", "a", "o", "c", "m", "y", "k"].map(coder => ({ coder, size: 32 })),
    ...["rgb565", "uyvy", "pal"].map(coder => ({ coder, size: 64 })),
    { coder: "yuv", size: 48 }, { coder: "mono", size: 4 }, { coder: "map", size: 800 }
];

for (const retained of [false, true]) {
    it.each(coders)(`identifies $coder prefixes and suffixes (retained=${retained})`, async ({ coder, size }) => {
        const bytes = Uint8Array.from({ length: size }, (_, index) => (13 + 7 * index) % 256);
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        // A neutral suffix ensures the one-letter prefix is independently recognized.
        const paths = ["sample.bin", `sample.${coder}`];
        for (const path of paths) await writeFuseFile(fs, `/${path}`, bytes);
        const files = new Map(paths.map(path => [path, bytes]));
        const inputs = [`${coder}:sample.bin`, `${coder.toUpperCase()}:sample.${coder}`,
            ...(coder.length > 1 ? [`sample.${coder}`] : [])];
        for (const ping of [[], ["-ping"]]) {
            const argv = [...ping, "-format", "%m %w %h;%[magick];", "-size", "8x4", "-depth", "8", ...inputs];
            const result = retained ? await runIdentifyCli(argv, { filesystem: fs, cwd: "/" })
                : runIdentifyCliSync(argv, files);
            expect(result).toEqual({ exitCode: 0, stdout: `${coder.toUpperCase()} 8 4;${coder.toUpperCase()};`.repeat(inputs.length), stderr: "" });
        }
    });

    it(`leaves unsupported prefixes and one-letter suffixes intact (retained=${retained})`, async () => {
        const bytes = new TextEncoder().encode("P3\n1 1\n255\n255 0 0\n");
        const files = new Map([["unknown:sample.r", bytes], ["sample.r", bytes]]);
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        for (const [path, value] of files) await writeFuseFile(fs, `/${path}`, value);
        const argv = ["-format", "%m %w %h;", ...files.keys()];
        const result = retained ? await runIdentifyCli(argv, { filesystem: fs, cwd: "/" }) : runIdentifyCliSync(argv, files);
        expect(result).toEqual({ exitCode: 0, stdout: "PPM 1 1;PPM 1 1;", stderr: "" });
    });
}

for (const retained of [false, true]) {
    it(`requires size and checks resource limits before reading packed pixels (retained=${retained})`, async () => {
        const bytes = new Uint8Array(16384);
        const files = new Map([["sample.bin", bytes]]);
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/sample.bin", bytes);
        let readBytes = 0;
        const filesystem = new Proxy(fs, { get(target, key) {
            if (key === "read") return async (...args: Parameters<typeof target.read>) => {
                readBytes += args[3];
                expect(readBytes).toBeLessThanOrEqual(4096); // The loader probes the header in one cached window.
                return target.read(...args);
            };
            const value = Reflect.get(target, key, target);
            return typeof value === "function" ? value.bind(target) : value;
        } });
        for (const { settings, error } of [
            { settings: [], error: "must specify image size for RGB565 input" },
            { settings: ["-size", "8x4", "-limit", "width", "7"], error: "width resource limit exceeded" },
            { settings: ["-size", "8x4", "-limit", "time", "0"], error: "time resource limit exceeded" },
            { settings: ["-size", "8x4", "-limit", "memory", "0", "-limit", "disk", "0"], error: "resource limit exceeded" }
        ]) {
            readBytes = 0;
            const argv = ["-format", "%m %w %h;", ...settings, "rgb565:sample.bin"];
            const result = retained ? await runIdentifyCli(argv, { filesystem, cwd: "/" }) : runIdentifyCliSync(argv, files);
            expect(result.exitCode).toBe(1);
            expect(result.stdout).toBe("");
            expect(result.stderr).toContain(error);
        }
    });
}

for (const command of [createIdentifyCommand(), createMagickCommand()]) {
    it(`routes ${command.name} packed stdin through the retained reader`, async () => {
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        const argv = [...(command.name === "magick" ? ["identify"] : []), "-format", "%m %w %h;", "-size", "8x4", "-depth", "8", "rgb565:-"];
        const argumentValues = createCommandArguments(argv);
        let stdout = "", stderr = "";
        const result = await command.execute({
            command: command.name, args: argumentValues.args, argumentValues, fs, cwd: "/", env: {},
            signal: new AbortController().signal,
            stdin: (async function* () { for (let i = 0; i < 64; i++) yield Uint8Array.of((13 + 7 * i) % 256); })(),
            stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        });
        expect({ ...result, stdout, stderr }).toEqual({ exitCode: 0, stdout: "RGB565 8 4;", stderr: "" });
    });
}
