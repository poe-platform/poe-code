import { readFileSync } from "node:fs";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { decodeImage } from "@poe-code/image-ast";
import { expect, it, onTestFinished } from "vitest";
import { runMagickCli, runMontageCli, runMontageCliSync } from "./index.js";

const fonts = ["DejaVuSans", "DejaVuSerif"].map(name =>
    new Uint8Array(readFileSync(new URL(`./fixtures/${name}.ttf`, import.meta.url))));

it.each(["sync", "retained"] as const)("renders supplied montage label and title fonts via %s", async mode => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const images = [];
    for (const font of fonts) {
        const files = new Map([["font.ttf", font]]);
        await writeFuseFile(fs, "/font.ttf", font!);
        const args = ["-font", "font.ttf", "-pointsize", "20", "-fill", "blue", "-label", "Wing",
            "-title", "Wing", "-size", "140x10", "xc:red", "-tile", "1x1", "-geometry", "+0+0", "out.png"];
        const result = mode === "sync" ? runMontageCliSync(args, files)
            : await runMontageCli(args, { filesystem: fs, cwd: "/" });
        expect(result, result.stderr).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
        const image = decodeImage(mode === "sync" ? files.get("out.png")! : await readFuseFile(fs, "/out.png"));
        // DejaVu 2.37 at 20pt/72dpi: ascent 19, descent -5. Montage reserves
        // 2 * 24 for the title and 24 + 4 for the label (MagickCore/montage.c).
        expect([image.width, image.height]).toEqual([140, 86]);
        for (const [start, end] of [[0, 48], [58, 86]]) {
            let ink = 0, antialiased = 0;
            for (let y = start!; y < end!; y++) for (let x = 0; x < image.width; x++) {
                const offset = (y * image.width + x) * 4;
                if (image.data[offset]! < 250 && image.data[offset + 2]! > 200) ink++;
                if (image.data[offset]! > 0 && image.data[offset]! < 250 && image.data[offset + 2]! > 200) antialiased++;
            }
            expect(ink).toBeGreaterThan(30);
            expect(antialiased).toBeGreaterThan(10);
        }
        images.push(image.data);
    }
    expect(images[0]).not.toEqual(images[1]);
});

it.each(["buffered", "magick"] as const)("accepts a supplied montage font via %s", async mode => {
    const files = new Map([["font.ttf", fonts[0]!]]);
    const args = ["-font", "font.ttf", "-label", "Hi", "-size", "80x10", "xc:red", "out.png"];
    const result = mode === "magick" ? await runMagickCli(["montage", ...args], files) : await runMontageCli(args, files);
    expect(result, result.stderr).toMatchObject({ exitCode: 0, stderr: "" });
    expect(decodeImage(files.get("out.png")!).height).toBeGreaterThan(10);
});

it.each(["sync", "retained"] as const)("preserves output for unreadable or oversized montage fonts via %s", async mode => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const original = new TextEncoder().encode("KEEP");
    for (const font of [undefined, new Uint8Array([1, 2, 3]), new Uint8Array(16 * 1024 * 1024 + 1)]) {
        const files = new Map([["out.png", original]]);
        await writeFuseFile(fs, "/out.png", original);
        if (font) { files.set("font.ttf", font); await writeFuseFile(fs, "/font.ttf", font); }
        const args = ["-font", "font.ttf", "-title", "Hi", "xc:red", "out.png"];
        const result = mode === "sync" ? runMontageCliSync(args, files)
            : await runMontageCli(args, { filesystem: fs, cwd: "/" });
        expect(result.exitCode).toBe(1);
        expect(result.stderr).toContain(font && font.length > 3 ? "font exceeds memory limit" : "unable to read font");
        expect(result.stdout).toBe("");
        expect(result.stdoutBytes).toBeUndefined();
        expect(mode === "sync" ? files.get("out.png") : await readFuseFile(fs, "/out.png")).toEqual(original);
    }
});

it("resets montage fonts and does not load unused fonts", () => {
    const args = ["-size", "40x10", "xc:red", "-geometry", "+0+0"];
    const baseline = runMontageCliSync([...args, "-label", "Hi", "png:-"], new Map());
    expect(runMontageCliSync([...args, "-font", "missing.ttf", "+font", "-label", "Hi", "png:-"], new Map())).toEqual(baseline);
    expect(runMontageCliSync([...args, "-font", "missing.ttf", "png:-"], new Map()).exitCode).toBe(0);
});

it("keeps explicit montage fonts ahead of family, weight, and style selectors", () => {
    const files = new Map([["font.ttf", fonts[0]!]]);
    const args = ["-font", "font.ttf", "-label", "Wing", "-title", "Wing", "-size", "140x10", "xc:red", "-geometry", "+0+0"];
    const baseline = runMontageCliSync([...args, "png:-"], files);
    expect(baseline.exitCode).toBe(0);
    // MagickCore/annotate.c renders an accessible explicit file before looking up
    // family/style/weight. A different face requires a different supplied file.
    expect(runMontageCliSync([...args, "-family", "Arial", "-weight", "Bold", "-style", "Italic", "png:-"], files)).toEqual(baseline);
});
