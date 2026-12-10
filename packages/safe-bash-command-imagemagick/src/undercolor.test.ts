import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { decodeImage } from "@poe-code/image-ast";

import { createCommandArguments } from "safe-bash-contracts/command";
import { onTestFinished, expect, it } from "vitest";
import { createMagickCommand, runMagickCli, runMagickCliSync, runMogrifyCli, runMontageCli } from "./index.js";

const font = new Uint8Array(readFileSync(new URL("./fixtures/DejaVuSans.ttf", import.meta.url)));
for (const mode of ["sync", "buffered", "retained", "command"] as const) {
    async function render(options: string[], background = "white") {
        const files = new Map([["font.ttf", font]]), fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/font.ttf", font);
        const argv = ["-size", "200x60", `xc:${background}`, "-font", "font.ttf", "-pointsize", "24", ...options, "out.png"];
        let stderr = "";
        const result = mode === "command" ? await createMagickCommand().execute({
            command: "magick", args: createCommandArguments(argv).args, cwd: "/", env: {}, fs:fs,
            signal: new AbortController().signal, stdin: (async function* () {})(),
            stdout: { async write() {} }, stderr: { async write(chunk) { stderr += typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk); } }
        }) : mode === "sync" ? runMagickCliSync(argv, files)
            : await runMagickCli(argv, mode === "buffered" ? files : { filesystem: fs, cwd: "/" });
        expect(result.exitCode, "stderr" in result ? result.stderr : stderr).toBe(0);
        return decodeImage(mode === "retained" || mode === "command" ? await readFuseFile(fs, "/out.png") : files.get("out.png")!);
    }
    function pixel(image: ReturnType<typeof decodeImage>, x: number, y: number) {
        return Array.from(image.data.slice((y * image.width + x) * 4, (y * image.width + x) * 4 + 4));
    }
    for (const option of ["-undercolor", "-box"]) {
        it(`${mode}: ${option} paints behind annotation without changing the canvas`, async () => {
            const image = await render([option, "yellow", "-annotate", "+20+40", "Hello"]);
            expect([image.width, image.height]).toEqual([200, 60]);
            expect(pixel(image, 25, 25)).toEqual([255, 255, 0, 255]);
            expect(pixel(image, 70, 45)).toEqual([255, 255, 0, 255]);
            expect(pixel(image, 10, 10)).toEqual([255, 255, 255, 255]);
            expect(Array.from(image.data).some((value, index) => index % 4 === 0 && value === 0)).toBe(true);
        });
    }
    it(`${mode}: blends translucent undercolor behind a south caption`, async () => {
        const image = await render(["-undercolor", "#00000080", "-fill", "white", "-gravity", "south", "-annotate", "+0+5", "Hello"]);
        expect(Array.from({ length: image.width * image.height }, (_, index) => pixel(image, index % image.width, Math.floor(index / image.width))))
            .toContainEqual([127, 127, 127, 255]);
        expect(pixel(image, 25, 25)).toEqual([255, 255, 255, 255]);
        expect(pixel(image, 100, 59)).toEqual([255, 255, 255, 255]);
    });
    it(`${mode}: renders a box with transparent text and retains alpha`, async () => {
        const image = await render(["-undercolor", "#ff000080", "-fill", "none", "-annotate", "+20+40", "Hello"], "none");
        expect(pixel(image, 25, 25)).toEqual([255, 0, 0, 128]);
        expect(pixel(image, 10, 10)[3]).toBe(0);
    });
    for (const reset of [["+undercolor"], ["+box"], ["-undercolor", "none"]]) {
        it(`${mode}: ${reset.join(" ")} clears undercolor`, async () => {
            const actual = await render(["-undercolor", "yellow", ...reset, "-annotate", "+20+40", "Hello"]);
            const plain = await render(["-annotate", "+20+40", "Hello"]);
            expect(actual.data).toEqual(plain.data);
        });
    }
}

for (const retained of [false, true]) {
    it(`snapshots undercolor for each annotation (retained=${retained})`, async () => {
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        const files = new Map<string, Uint8Array>();
        const result = await runMagickCli(["-size", "100x60", "xc:white", "-pointsize", "12", "-fill", "none",
            "-undercolor", "yellow", "-annotate", "+5+20", "A", "+undercolor", "-annotate", "+50+20", "B", "out.png"],
            retained ? { filesystem: fs, cwd: "/" } : files);
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        const image = decodeImage(retained ? await readFuseFile(fs, "/out.png") : files.get("out.png")!);
        expect(Array.from(image.data.slice((10 * 100 + 6) * 4, (10 * 100 + 6) * 4 + 4))).toEqual([255, 255, 0, 255]);
        expect(Array.from(image.data.slice((10 * 100 + 51) * 4, (10 * 100 + 51) * 4 + 4))).toEqual([255, 255, 255, 255]);
    });
    for (const option of ["-undercolor", "-box"]) {
        it(`rejects missing or invalid ${option} without replacing output (retained=${retained})`, async () => {
            for (const args of [[option], [option, "invalid-color", "out.png"]]) {
                const fs = createMemoryFuseFileSystem();
                onTestFinished(() => fs.destroy());
                const bytes = new Uint8Array([1, 2, 3]), files = new Map([["out.png", bytes]]);
                await writeFuseFile(fs, "/out.png", bytes);
                const result = await runMagickCli(["xc:white", ...args], retained ? { filesystem: fs, cwd: "/" } : files);
                expect(result.exitCode).not.toBe(0);
                expect(retained ? await readFuseFile(fs, "/out.png") : files.get("out.png")).toEqual(bytes);
            }
        });
    }
    it(`accepts undercolor in mogrify and montage (retained=${retained})`, async () => {
        const files = new Map<string, Uint8Array>(), fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        const input = retained ? { filesystem: fs, cwd: "/" } : files;
        expect((await runMagickCli(["-size", "30x30", "xc:white", "input.png"], input)).exitCode).toBe(0);
        expect((await runMogrifyCli(["-undercolor", "yellow", "-pointsize", "12", "-annotate", "+5+20", "A", "input.png"], input)).exitCode).toBe(0);
        expect((await runMontageCli(["input.png", "-box", "red", "-annotate", "+15+20", "B", "+box", "-geometry", "+0+0", "out.png"], input)).exitCode).toBe(0);
        const image = decodeImage(retained ? await readFuseFile(fs, "/out.png") : files.get("out.png")!);
        const colors = Array.from({ length: image.width * image.height }, (_, i) => Array.from(image.data.slice(i * 4, i * 4 + 4)));
        expect(colors).toContainEqual([255, 255, 0, 255]);
        expect(colors).toContainEqual([255, 0, 0, 255]);
    });
}
