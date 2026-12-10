import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, type CommandContext } from "safe-bash-contracts/command";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage, encodeImage } from "@poe-code/image-ast";

import { createConvertCommand, createMagickCommand, runConvertCli, runConvertCliSync } from "./index.js";

for (const mode of ["buffered", "retained", "sync"] as const) {
    // ImageMagick 7.1.2: opaque RGB PNG input, decoded to 8-bit RGBA.
    it.each([
        [[225, 75, 73], 0],
        [[225, 104, 73], 0],
        [[225, 105, 73], 255],
        [[128, 128, 128], 255],
    ] as const)(`uses native RGB intensity for %j via ${mode}`, async (pixel, expected) => {
        const input = encodeImage({ width: 1, height: 1, data: new Uint8Array([...pixel, 255]), format: "png", space: "srgb", channels: 3, depth: "uchar", density: 72, hasAlpha: false }, { format: "png" }).data;
        const files = new Map([["in.png", input]]);
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/in.png", input);
        const args = ["in.png", "-threshold", "50%", "out.png"];
        const result = mode === "sync" ? runConvertCliSync(args, files)
            : await runConvertCli(args, mode === "retained" ? { filesystem:filesystem, cwd: "/" } : files);
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        const output = mode === "retained" ? await readFuseFile(filesystem, "/out.png") : files.get("out.png")!;
        expect([...decodeImage(output).data]).toEqual([expected, expected, expected, 255]);
    });
    // Native ImageMagick Q16 output for the two RGBA pixels below.
    it.each([
        ["R", [255, 30, 100, 200, 0, 150, 10, 100]],
        ["G", [200, 0, 100, 200, 100, 255, 10, 100]],
        ["B", [200, 30, 0, 200, 100, 150, 0, 100]],
        ["A", [200, 30, 100, 255, 100, 150, 10, 0]],
        ["RGB", [255, 0, 0, 200, 0, 255, 0, 100]],
        ["RGBA", [255, 0, 0, 255, 0, 255, 0, 0]],
    ] as const)(`thresholds only selected %s channels via ${mode}`, async (channel, expected) => {
        const input = encodeImage({ width: 2, height: 1, data: new Uint8Array([200, 30, 100, 200, 100, 150, 10, 100]), format: "png", space: "srgb", channels: 4, depth: "uchar", density: 72, hasAlpha: true }, { format: "png" }).data;
        const files = new Map([["in.png", input]]);
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/in.png", input);
        const args = ["in.png", "-channel", channel, "-threshold", "50%", "out.png"];
        const result = mode === "sync"
            ? runConvertCliSync(args, files)
            : await runConvertCli(args, mode === "retained" ? { filesystem:filesystem, cwd: "/" } : files);
        expect(result).toMatchObject({ exitCode: 0 });
        const output = mode === "retained" ? await readFuseFile(filesystem, "/out.png") : files.get("out.png")!;
        expect([...decodeImage(output).data]).toEqual(expected);
    });
    // Native ImageMagick Q16, 1x1 #804020 input, decoded to 8-bit RGBA.
    it.each([
        ["-threshold", "128", [255, 255, 255, 255]],
        ["-threshold", "32768", [0, 0, 0, 255]],
        ["-threshold", "65535", [0, 0, 0, 255]],
        ["-threshold", "50%", [0, 0, 0, 255]],
        ["-black-threshold", "128", [128, 64, 32, 255]],
        ["-black-threshold", "32768", [0, 0, 0, 255]],
        ["-black-threshold", "65535", [0, 0, 0, 255]],
        ["-black-threshold", "50%", [0, 0, 0, 255]],
        ["-white-threshold", "128", [255, 255, 255, 255]],
        ["-white-threshold", "32768", [128, 64, 32, 255]],
        ["-white-threshold", "65535", [128, 64, 32, 255]],
        ["-white-threshold", "50%", [128, 64, 32, 255]],
    ] as const)(`matches native %s %s via ${mode}`, async (operator, threshold, expected) => {
        const files = new Map<string, Uint8Array>();
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        const args = ["-size", "1x1", "xc:#804020", operator, threshold, "out.png"];
        const result = mode === "sync"
            ? runConvertCliSync(args, files)
            : await runConvertCli(args, mode === "retained" ? { filesystem:filesystem, cwd: "/" } : files);
        expect(result).toMatchObject({ exitCode: 0 });
        const output = mode === "retained" ? await readFuseFile(filesystem, "/out.png") : files.get("out.png")!;
        expect([...decodeImage(output).data]).toEqual(expected);
    });
}

for (const mode of ["buffered", "retained", "sync", "convert", "magick"] as const) {
    // ImageMagick 7.1.2 Q16-HDRI, RGBA PNG input, -threshold 45%, decoded RGBA.
    it.each([
        [[], [0, 0, 0, 0, 255, 255, 255, 255, 0, 0, 0, 0, 255, 255, 255, 255]],
        [["-channel", "R", "+channel"], [0, 0, 0, 0, 255, 255, 255, 255, 0, 0, 0, 0, 255, 255, 255, 255]],
        [["-channel", "Default"], [0, 0, 0, 0, 255, 255, 255, 255, 0, 0, 0, 0, 255, 255, 255, 255]],
        [["-channel", "dEfAuLt"], [0, 0, 0, 0, 255, 255, 255, 255, 0, 0, 0, 0, 255, 255, 255, 255]],
        [["-channel", "R", "-channel", "Default"], [0, 0, 0, 0, 255, 255, 255, 255, 0, 0, 0, 0, 255, 255, 255, 255]],
        [["-channel", "Default,!Red,Red"], [0, 0, 0, 0, 255, 255, 255, 255, 0, 0, 0, 0, 255, 255, 255, 255]],
        [["-channel", "RGB"], [0, 0, 0, 255, 0, 255, 255, 255, 0, 0, 0, 128, 0, 255, 255, 0]],
        [["-channel", "RGBA"], [0, 0, 0, 255, 0, 255, 255, 255, 0, 0, 0, 255, 0, 255, 255, 0]],
        [["-channel", "RGBA,Sync"], [0, 0, 0, 255, 0, 255, 255, 255, 0, 0, 0, 255, 0, 255, 255, 0]],
        [["-channel", "Default,!Sync"], [0, 0, 0, 255, 0, 255, 255, 255, 0, 0, 0, 255, 0, 255, 255, 0]],
        [["-channel", "Default,!Black"], [0, 0, 0, 255, 0, 255, 255, 255, 0, 0, 0, 255, 0, 255, 255, 0]],
        [["-channel", "Default,!ReadMask"], [0, 0, 0, 255, 0, 255, 255, 255, 0, 0, 0, 255, 0, 255, 255, 0]],
        [["-channel", "A"], [0, 37, 74, 255, 100, 150, 200, 255, 0, 37, 74, 255, 100, 150, 200, 0]],
    ] as const)(`matches native threshold alpha for %j via ${mode}`, async (channels, expected) => {
        const input = encodeImage({ width: 4, height: 1, data: new Uint8Array([0, 37, 74, 255, 100, 150, 200, 255, 0, 37, 74, 128, 100, 150, 200, 0]), format: "png", space: "srgb", channels: 4, depth: "uchar", density: 72, hasAlpha: true }, { format: "png" }).data;
        const files = new Map([["/in.png", input]]);
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/in.png", input);
        const args = ["/in.png", ...channels, "-threshold", "45%", mode === "magick" ? "PNG32:/out.png" : "/out.png"];
        let result;
        if (mode === "convert" || mode === "magick") {
            const argumentValues = createCommandArguments(args);
            const context = {
                command: mode, args: argumentValues.args, argumentValues, cwd: "/", env: {},
                signal: new AbortController().signal, fs: filesystem,
                stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} }, registerCleanup() {}
            } satisfies CommandContext;
            result = await (mode === "magick" ? createMagickCommand() : createConvertCommand()).execute(context);
        } else {
            result = mode === "sync" ? runConvertCliSync(args, files)
                : await runConvertCli(args, mode === "retained" ? { filesystem:filesystem, cwd: "/" } : files);
        }
        expect(result.exitCode).toBe(0);
        const output = mode === "buffered" || mode === "sync" ? files.get("/out.png")! : await readFuseFile(filesystem, "/out.png");
        expect([...decodeImage(output).data]).toEqual(expected);
    });
}
