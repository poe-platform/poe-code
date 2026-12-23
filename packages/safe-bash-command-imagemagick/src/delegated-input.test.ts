import { readFileSync } from "node:fs";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { encodeImage } from "@poe-code/image-ast/portable";
import { expect, it, onTestFinished } from "vitest";
import { runConvertCli, runConvertCliSync, runIdentifyCli, runIdentifyCliSync } from "./index.js";
import fixtures from "./delegated-input-fixtures.json" with { type: "json" };

// Independently encoded 64x64 images from ImageMagick 7.1.2-37 Q8.
const coders = { cal: "cal", cals: "cal", jp2: "jp2", j2k: "j2k", j2c: "j2k", jpc: "j2k", jpm: "jp2", jxl: "jxl", jng: "jng" } as const;
const heif = readFileSync(new URL("./fixtures/mini-classic.avif", import.meta.url));
const sentinel = new TextEncoder().encode("SAVED");
const png = encodeImage({ width: 1, height: 1, data: Uint8Array.of(255, 0, 0, 255), format: "png", space: "srgb", channels: 4, depth: "uchar", density: 72, hasAlpha: false }, { format: "png" }).data;

for (const retained of [false, true]) {
    for (const [coder, format] of Object.entries(coders)) {
        it(`routes ${coder} before decoding and preserves failed output (retained=${retained})`, async () => {
            const bytes = Buffer.from(fixtures[format], "base64");
            const files = new Map<string, Uint8Array>([[`input.${coder}`, bytes], ["input.bin", bytes], ["input.png", png], ["out.png", sentinel]]);
            const filesystem = createMemoryFuseFileSystem(); onTestFinished(() => filesystem.destroy());
            for (const [path, data] of files) await writeFuseFile(filesystem, path.startsWith("/") ? path : `/${path}`, data);
            const input = retained ? { filesystem, cwd: "/" } : files;
            for (const path of [`${coder}:input.${coder}`, `${coder.toUpperCase()}:input.bin[0]`, `${coder}:input.png`]) {
                for (const result of [await runConvertCli([path, "out.png"], input), await runIdentifyCli([path], input)]) {
                    expect(result.exitCode).toBe(1);
                    expect(result.stdout).toBe("");
                    expect(result.stderr).toContain(`no decode delegate for this image format '${coder.toUpperCase()}'`);
                    expect(result.stderr).not.toContain("unable to open image");
                }
                expect(retained ? await readFuseFile(filesystem, "/out.png") : files.get("out.png")).toEqual(sentinel);
            }
            for (const run of [runConvertCli, runIdentifyCli]) {
                // Suffix and neutral names still use the existing byte detection path.
                for (const name of [`input.${coder}`, "input.bin"]) {
                    const result = await run([name, ...(run === runConvertCli ? ["control.png"] : [])], input);
                    expect(result.stderr).not.toContain("unable to open image");
                    expect(result.stderr).not.toContain(`no decode delegate for this image format '${coder.toUpperCase()}'`);
                }
                const result = await run([`${coder}:missing.bin`, ...(run === runConvertCli ? ["out.png"] : [])], input);
                expect(result.exitCode).toBe(1);
                expect(result.stderr).toContain("unable to open image");
                expect(result.stderr).not.toContain("no decode delegate");
            }
            expect(retained ? await readFuseFile(filesystem, "/out.png") : files.get("out.png")).toEqual(sentinel);
        });
    }
    it(`keeps suffix sniffing and literal colon filenames (retained=${retained})`, async () => {
        const files = new Map([['input.cal', png], ['input.bin', png], ['photo:input.png', png], ['/cal:literal.png', png], ['input.heif', heif]]);
        const filesystem = createMemoryFuseFileSystem(); onTestFinished(() => filesystem.destroy());
        for (const [path, data] of files) await writeFuseFile(filesystem, path.startsWith("/") ? path : `/${path}`, data);
        const input = retained ? { filesystem, cwd: "/" } : files;
        for (const path of ['input.cal', 'input.bin', 'photo:input.png', '/cal:literal.png']) {
            expect(await runConvertCli([path, 'out.png'], input)).toMatchObject({ exitCode: 0, stderr: '' });
            expect(await runIdentifyCli(['-format', '%m', path], input)).toMatchObject({ exitCode: 0, stdout: 'PNG', stderr: '' });
        }
        for (const coder of ["heic", "heif"]) {
            expect(await runConvertCli([`${coder}:input.heif`, "PNG24:out.png"], input)).toMatchObject({ exitCode: 0, stderr: "" });
            expect(await runIdentifyCli(["-format", "%w %h", `${coder}:input.heif`], input)).toMatchObject({ exitCode: 0, stdout: "8 8", stderr: "" });
        }
    });
}

it("keeps synchronous conversion and identify diagnostics consistent", () => {
    const files = new Map([["input.bin", png], ["out.png", sentinel]]);
    for (const coder of Object.keys(coders)) {
        for (const result of [runConvertCliSync([`${coder}:input.bin`, "out.png"], files), runIdentifyCliSync([`${coder}:input.bin`], files)]) {
            expect(result).toMatchObject({ exitCode: 1, stdout: "", stderr: expect.stringContaining(`no decode delegate for this image format '${coder.toUpperCase()}'`) });
        }
    }
    expect(files.get("out.png")).toEqual(sentinel);
});
