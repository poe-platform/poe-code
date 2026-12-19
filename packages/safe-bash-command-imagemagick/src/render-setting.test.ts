import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, it, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runMagickCli, runMagickCliSync, runConvertCliSync, runMontageCliSync } from "./index.js";
import fixtures from "./fixtures/render-setting.json" with { type: "json" };

const font = new Uint8Array(readFileSync(new URL("./fixtures/DejaVuSans.ttf", import.meta.url)));
const keep = new TextEncoder().encode("KEEP");

for (const mode of ["sync", "buffered", "command"] as const) {
    async function run(args: string[], inputs: Map<string, Uint8Array> = new Map()) {
        const files = new Map([["/out.raw", keep], ["/font.ttf", font], ...inputs]);
        if (mode !== "command") {
            const result = mode === "sync" ? runMagickCliSync(args, files) : await runMagickCli(args, files);
            return { result, pixels: files.get("/out.raw")! };
        }
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
        const argumentValues = createCommandArguments(args);
        const result = await createMagickCommand().execute({
            command: "magick", args: argumentValues.args, argumentValues, cwd: "/", env: {}, fs,
            signal: new AbortController().signal, stdin: (async function* () {})(),
            stdout: { async write() {} }, stderr: { async write() {} }
        });
        return { result, pixels: await readFuseFile(fs, "/out.raw") };
    }

    // Recorded Q16 rectangle reference, two sizes and both render settings.
    it.each(fixtures)(`${mode}: matches recorded rectangle $size $args`, async ({ args, input, hash }) => {
        const { result, pixels } = await run(args, new Map([["/in.pam", Uint8Array.from(Buffer.from(input, "hex"))]]));
        expect(result.exitCode).toBe(0);
        expect(createHash("sha256").update(pixels).digest("hex")).toBe(hash);
    });

    for (const operation of [["-annotate", "+10+40", "Hello"], ["-draw", "text 10,40 'Hello'"]]) {
        it(`${mode}: applies render in order to ${operation[0]}`, async () => {
            const prefix = ["-size", "200x60", "xc:white", "-font", "/font.ttf", "-pointsize", "24"];
            const suffix = ["-depth", "8", "rgb:/out.raw"];
            for (const sequence of [["-render", ...operation], ["-render", ...operation, "+render"]]) {
                const disabled = await run([...prefix, ...sequence, ...suffix]);
                expect(disabled.result.exitCode).toBe(0);
                expect(disabled.pixels.length).toBe(200 * 60 * 3);
                expect(disabled.pixels.every(value => value === 255)).toBe(true);
            }
            for (const sequence of [["+render", ...operation], ["-render", ...operation, "+render", ...operation], [...operation, "-render", ...operation]]) {
                const enabled = await run([...prefix, ...sequence, ...suffix]);
                expect(enabled.result.exitCode).toBe(0);
                // Recorded ImageMagick 7.1.2-35 / DejaVu Sans 2.37 annotation-font fixture.
                expect(createHash("sha256").update(enabled.pixels).digest("hex"))
                    .toBe("2dadcd4c160ec8c2da840474a5f190613f1b1d58e08fe8f9c6c3e137dad3a781");
            }
        });
    }

    // label/caption create their own DrawInfo from ImageInfo; -render is a draw-only setting.
    // Recorded text-spacing fixtures establish that generated text remains rendered.
    it.each([
        { args: ["-kerning", "5", "label:Hello"], hash: "67d259c2bd071792e7721542549c29fb8409ce6a68ab7b11b625fe31dd5bad32" },
        { args: ["-size", "60x", "-interline-spacing", "20", "caption:aa bb cc"], hash: "337110669b4d756778b01a3dbedaaadf6e7aa912ee9e7d9f0f0ced9dd88310a7" }
    ])(`${mode}: preserves generated text $args`, async ({ args, hash }) => {
        for (const settings of [["-render"], ["-render", "+render"]]) {
            const { result, pixels } = await run(["-font", "/font.ttf", "-pointsize", "24", ...settings, ...args, "-depth", "8", "rgba:/out.raw"]);
            expect(result.exitCode).toBe(0);
            expect(createHash("sha256").update(pixels).digest("hex")).toBe(hash);
        }
    });

    it.each([["-draw", "rectangle 1,1"], ["-fill", "invalid-color"], ["-render=bad"], ["+render=bad"]])(
        `${mode}: rejects invalid drawing settings %j before replacing output`, async (...invalid) => {
            const { result, pixels } = await run(["-size", "7x5", "xc:white", "-render", ...invalid, "rgba:/out.raw"]);
            expect(result.exitCode).not.toBe(0);
            expect(pixels).toEqual(keep);
        });
}

for (const command of [runConvertCliSync, runMontageCliSync]) {
    it(`${command.name}: accepts render settings around drawing and annotation`, () => {
        const files = new Map<string, Uint8Array>();
        const args = ["-size", "7x5", "xc:white", "-render", "-fill", "blue", "-draw", "rectangle 0,0 6,4",
            "-annotate", "+0+3", "I", "+render", "-fill", "red", "-draw", "point 1,1"];
        if (command === runMontageCliSync) args.push("-geometry", "+0+0");
        const result = command([...args, "-depth", "8", "rgb:/out.raw"], files);
        expect(result.exitCode, result.stderr).toBe(0);
        const expected = new Uint8Array(7 * 5 * 3).fill(255);
        expected.set([255, 0, 0], (7 + 1) * 3);
        expect(files.get("/out.raw")).toEqual(expected);
    });
}
