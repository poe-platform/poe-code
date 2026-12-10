import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { onTestFinished, expect, it } from "vitest";

import { runMagickCli, runMagickCliSync } from "./index.js";

const font = new Uint8Array(readFileSync(new URL("./fixtures/DejaVuSans.ttf", import.meta.url)));
for (const mode of ["sync", "buffered", "stored"] as const) {
    for (const operator of ["annotate", "draw", "label", "caption"]) {
        it.each(["none", "yellow"].flatMap(fill => [0, 1, 2].map(width => ({ fill, width }))))(`${mode}: ${operator} paints $fill fill with stroke width $width`, async ({ fill, width }) => {
            const files = new Map([["font.ttf", font]]), fs = createMemoryFuseFileSystem();
            onTestFinished(() => fs.destroy());
            await writeFuseFile(fs, "/font.ttf", font);
            const argv = ["-font", "font.ttf", "-pointsize", "36", "-size", "200x100", "-background", "white",
                "-fill", fill, "-stroke", "red", ...(width === 1 ? [] : ["-strokewidth", String(width)]),
                ...(operator === "annotate" ? ["xc:white", "-annotate", "+20+60", "Hello"]
                    : operator === "draw" ? ["xc:white", "-draw", "text 20,60 'Hello'"] : [`${operator}:Hello`]),
                "-depth", "8", "rgb:out"];
            const result = mode === "sync" ? runMagickCliSync(argv, files)
                : await runMagickCli(argv, mode === "stored" ? { filesystem: fs, cwd: "/" } : files);
            expect(result.exitCode, result.stderr).toBe(0);
            const pixels = mode === "stored" ? await readFuseFile(fs, "/out") : files.get("out")!;
            let red = 0, yellow = 0, white = 0;
            for (let i = 0; i < pixels.length; i += 3) {
                if (pixels[i]! > 200 && pixels[i + 1]! < 200 && pixels[i + 2]! < 200) red++;
                if (pixels[i]! > 200 && pixels[i + 1]! > 200 && pixels[i + 2]! < 80) yellow++;
                if (pixels[i]! > 240 && pixels[i + 1]! > 240 && pixels[i + 2]! > 240) white++;
            }
            if (width === 0) expect(red).toBe(0);
            else expect(red).toBeGreaterThan(100);
            if (fill === "none") expect(yellow).toBe(0);
            if (fill === "yellow") expect(yellow).toBeGreaterThan(20);
            expect(white).toBeGreaterThan(1000);
        });
    }
}
