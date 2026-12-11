import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage, encodeImage } from "@poe-code/image-ast";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runConvertCli, runConvertCliSync } from "./index.js";

for (const depth of [8, 16] as const) for (const mode of ["command", "retained", "buffered", "sync"] as const) {
    it.each([
        [["-dither", "FloydSteinberg"], "010010010100100100010101010010010010001001001"],
        [["-dither", "FloydSteinberg", "-define", "dither:diffusion-amount=0%"], "0".repeat(45)],
        [["-dither", "FloydSteinberg", "-define", "dither:diffusion-amount=50%"], "000000000010101010000000001101010100000000010"],
        [["-dither", "FloydSteinberg", "-define", "dither:diffusion-amount=0.5"], "000000000010101010000000001101010100000000010"],
        [["-dither", "FloydSteinberg", "-define", "dither:diffusion-amount=100%"], "010010010100100100010101010010010010001001001"],
        [["-dither", "FloydSteinberg", "-define", "dither:diffusion-amount=0%", "+define", "dither:diffusion-amount"], "010010010100100100010101010010010010001001001"],
        [["-define", "dither:diffusion-amount=0%"], "0".repeat(45)],
        [["-define", "dither:diffusion-amount=50%"], "0".repeat(45)],
        [["-define", "dither:diffusion-amount=100%"], "000011000000011000000000000000000001111100001"],
        [["+dither", "-define", "dither:diffusion-amount=100%"], "0".repeat(45)],
    ] as const)(`${mode}: depth=${depth} remaps with %j`, async (options, expected) => {
        // Native ImageMagick: -size 9x5 xc:'#606060', black/white palette.
        const input = encodeImage({ width: 9, height: 5,
            data: Uint8Array.from({ length: 45 * 4 }, (_, i) => i % 4 === 3 ? 255 : 96),
            ...(depth === 16 ? { data16: Uint16Array.from({ length: 45 * 4 }, (_, i) => (i % 4 === 3 ? 255 : 96) * 257) } : {}),
            format: "png", space: "srgb", channels: 3, depth: depth === 16 ? "ushort" : "uchar", density: 72, hasAlpha: false
        }, { format: "png" }).data;
        const palette = encodeImage({ width: 2, height: 1,
            data: Uint8Array.of(0, 0, 0, 255, 255, 255, 255, 255),
            format: "png", space: "srgb", channels: 3, depth: "uchar", density: 72, hasAlpha: false
        }, { format: "png" }).data;
        const files = new Map([["in.png", input], ["palette.png", palette]]), fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/in.png", input);
        await writeFuseFile(fs, "/palette.png", palette);
        const argv = ["in.png", ...options, "-remap", "palette.png", "PNG64:out.png"];
        const args = createCommandArguments(argv);
        const result = mode === "command" ? await createMagickCommand().execute({
            command: "magick", args: args.args, argumentValues: args, cwd: "/", env: {}, fs:fs,
            signal: new AbortController().signal, stdin: (async function* () {})(),
            stdout: { async write() {} }, stderr: { async write() {} }
        }) : mode === "sync" ? runConvertCliSync(argv, files)
            : await runConvertCli(argv, mode === "retained" ? { filesystem: fs, cwd: "/" } : files);
        expect(result.exitCode).toBe(0);
        const output = mode === "command" || mode === "retained" ? await readFuseFile(fs, "/out.png") : files.get("out.png")!;
        if (depth === 16) expect(Array.from(decodeImage(output).data16!).filter((_, i) => i % 4 === 0).map(value => value / 65535).join("")).toBe(expected);
        expect(Array.from(decodeImage(output).data).filter((_, i) => i % 4 === 0).map(value => value / 255).join("")).toBe(expected);
    });
}
