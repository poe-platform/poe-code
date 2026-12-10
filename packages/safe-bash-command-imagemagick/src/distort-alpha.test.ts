import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

const input = new Uint8Array(readFileSync(new URL("./fixtures/distort-rgb.png", import.meta.url)));

for (const mode of ["buffered", "retained", "sync", "command"] as const) {
    async function run(args: string[]) {
        const files = new Map([["/in.png", input]]), filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/in.png", input);
        if (mode !== "command") return mode === "sync" ? runMagickCliSync(args, files)
            : runMagickCli(args, mode === "retained" ? { filesystem:filesystem, cwd: "/" } : files);
        let stdout = "", stderr = "";
        const arguments_ = createCommandArguments(args);
        const result = await createMagickCommand().execute({
            command: "magick", args: arguments_.args, cwd: "/", env: {}, fs: filesystem,
            stdin: (async function* () {})(), signal: new AbortController().signal,
            stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
            stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
        });
        return { ...result, stdout, stderr };
    }

    // ImageMagick 7.1.2-35 Q16-HDRI; sampling differences stay below 0.0005.
    it.each([
        ["SRT", "10", 0.269384],
        ["Affine", "0,0 1,1", 0.289003],
        ["Perspective", "0,0 0,0 23,0 23,2 0,15 0,15 23,15 23,13", 0.266946],
        ["Barrel", "0 0 0.1", 0.272792],
    ] as const)(`preserves RGB channels, type, mean and separation for %s (${mode})`, async (method, geometry, mean) => {
        const result = await run(["/in.png", "-distort", method, geometry,
            "-format", "%[channels]|%[type]|%[fx:mean]\n", "-write", "info:",
            "-separate", "-format", "%[fx:mean]\n", "info:"]);
        expect(result.exitCode, result.stderr).toBe(0);
        const [summary, ...planes] = result.stdout.trim().split("\n");
        const [channels, type, actualMean] = summary!.split("|");
        expect(channels).toBe("srgb  3.0");
        expect(type).toBe("TrueColor");
        expect(planes).toHaveLength(3);
        expect(Number(actualMean)).toBeCloseTo(mean, 3);
        expect(Number(actualMean)).toBeCloseTo(planes.reduce((sum, plane) => sum + Number(plane), 0) / 3, 5);
    });

    it(`omits an invented alpha sample from distorted txt output (${mode})`, async () => {
        const result = await run(["/in.png", "-distort", "SRT", "10", "-scale", "1x1!", "txt:"]);
        expect(result.exitCode, result.stderr).toBe(0);
        expect(result.stdout).toBe("# ImageMagick pixel enumeration: 1,1,0,255,srgb\n"
            + "0,0: (74,69,63)  #4A453F  srgb(29.1618%,27.0401%,24.6135%)\n");
    });

    for (const operator of ["-distort", "+distort"]) {
        it.each([
            [[], "srgb  3.0", 0],
            [["-alpha", "set"], "srgba 4.0", 1],
            [["-alpha", "set", "-channel", "A", "-evaluate", "set", "50%", "+channel"], "srgba 4.0", 32768 / 65535],
            [["-virtual-pixel", "transparent"], "srgba 4.0", 0],
            [["-background", "none", "-virtual-pixel", "background"], "srgba 4.0", 0],
            [["-background", "none"], "srgba 4.0", 1],
        ] as const)(`preserves or enables alpha for ${operator} with %j (${mode})`, async (options, channels, alpha) => {
            const result = await run(["/in.png", ...options, operator, "Affine", "0,0 10,10",
                "-format", "%[channels]|%[fx:minima.a]", "info:"]);
            expect(result.exitCode, result.stderr).toBe(0);
            const [actualChannels, minimum] = result.stdout.split("|");
            expect(actualChannels).toBe(channels);
            if (channels === "srgba 4.0") expect(Number(minimum)).toBeCloseTo(alpha, 5);
        });
    }
}
