import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { onTestFinished, expect, it } from "vitest";

import { decodeImage } from "@poe-code/image-ast";
import { runMagickCli, runMagickCliSync } from "./index.js";

const font = new Uint8Array(readFileSync(new URL("./fixtures/DejaVuSans.ttf", import.meta.url)));
const settings = [["-weight", "Bold"], ["-weight", "700"], ["-style", "Italic"], ["-family", "Arial"]];

for (const mode of ["buffered", "retained", "sync"] as const) {
    it.each(settings)(`accepts %s %s without changing explicit-font annotation (${mode})`, async (...setting) => {
        const files = new Map([["/font.ttf", font]]), filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/font.ttf", font);
        const run = async (options: string[]) => {
            const args = ["-size", "200x60", "xc:white", "-font", "/font.ttf", "-pointsize", "24", ...options,
                "-annotate", "+20+40", "Hello", "/out.png"];
            const result = mode === "sync" ? runMagickCliSync(args, files)
                : await runMagickCli(args, mode === "retained" ? { filesystem:filesystem, cwd: "/" } : files);
            expect(result.exitCode, result.stderr).toBe(0);
            return decodeImage(mode === "retained" ? await readFuseFile(filesystem, "/out.png") : files.get("/out.png")!);
        };
        const baseline = await run([]);
        const actual = await run(setting);
        expect([actual.width, actual.height]).toEqual([200, 60]);
        expect(actual.data).toEqual(baseline.data);
        expect(actual.data.some(value => value === 0)).toBe(true);
    });

    it.each(["-weight", "-style", "-family"])(`rejects missing %s argument (${mode})`, async option => {
        const files = new Map([["/out.png", new TextEncoder().encode("KEEP")]]), filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/out.png", files.get("/out.png")!);
        const args = ["xc:white", option, "/out.png"];
        const result = mode === "sync" ? runMagickCliSync(args, files)
            : await runMagickCli(args, mode === "retained" ? { filesystem:filesystem, cwd: "/" } : files);
        expect(result.exitCode).not.toBe(0);
        expect(result.stderr).toContain(`missing argument for ${option}`);
        expect(new TextDecoder().decode(mode === "retained" ? await readFuseFile(filesystem, "/out.png") : files.get("/out.png")!)).toBe("KEEP");
    });
}

it.each(["convert", "mogrify", "montage"])("accepts font attributes with fallback glyphs in %s", async command => {
    const files = new Map<string, Uint8Array>();
    expect((await runMagickCli(["-size", "30x20", "xc:white", "/in.png"], files)).exitCode).toBe(0);
    const result = await runMagickCli([command, ...settings.flat(), "+weight", "+style", "+family",
        ...(command === "mogrify" ? ["-annotate", "+2+12", "Hi", "/in.png"] : ["/in.png", "-annotate", "+2+12", "Hi", "/out.png"])], files);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(decodeImage(files.get(command === "mogrify" ? "/in.png" : "/out.png")!).data.some(value => value === 0)).toBe(true);
});
