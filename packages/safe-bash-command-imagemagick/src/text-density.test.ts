import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runMagickCliSync } from "./index.js";

for (const mode of ["buffered", "command"] as const) {
    async function render(density: number, pointsize: number, operation: string[]) {
        const args = ["-size", "300x120", "xc:white", "-density", String(density),
            "-pointsize", String(pointsize), ...operation, "out.png"];
        const files = new Map<string, Uint8Array>(), fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        const result = mode === "buffered" ? runMagickCliSync(args, files) : await createMagickCommand().execute({
            command: "magick", args: createCommandArguments(args).args, cwd: "/", env: {}, fs:fs,
            signal: new AbortController().signal, stdin: (async function* () {})(),
            stdout: { async write() {} }, stderr: { async write() {} }
        });
        expect(result.exitCode).toBe(0);
        return decodeImage(mode === "buffered" ? files.get("out.png")! : await readFuseFile(fs, "/out.png"));
    }

    it.each([
        ["-annotate", "+20+50", "Hello"],
        ["-draw", "text 20,50 'Hello'"]
    ])(`${mode}: keeps the text baseline in pixels for %j`, async (...operation) => {
        for (const [density, top, width, height] of [[72, 32, 77, 18], [144, 14, 150, 36]] as const) {
            const image = await render(density, 24, operation);
            let left = image.width, right = -1, first = image.height, last = -1;
            for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) {
                if (image.data[(y * image.width + x) * 4]! < 255) {
                    left = Math.min(left, x); right = Math.max(right, x);
                    first = Math.min(first, y); last = Math.max(last, y);
                }
            }
            expect([left, first, right - left + 1, last - first + 1]).toEqual([20, top, width, height]);
        }
    });

    for (const density of [36, 83, 144]) {
        it.each([
            ["-annotate", "+20+50", "Hello"],
            ["-annotate", "30x15+20+50", "Hello"],
            ["-gravity", "center", "-annotate", "+7-3", "Hello"],
            ["-gravity", "southeast", "-annotate", "+7+3", "Hello"],
            ["-draw", "text 20,50 'Hello'"],
            ["-draw", "translate 10,5 text 20,50 'Hello' polygon 1,2 11,2 7,14"]
        ])(`${mode}: density ${density} scales font size while keeping drawing coordinates for %j`, async (...operation) => {
            const actual = await render(density, 24, operation);
            const expected = await render(72, 24 * density / 72, operation);
            expect(actual.width).toBe(expected.width);
            expect(actual.height).toBe(expected.height);
            expect(Buffer.from(actual.data).equals(Buffer.from(expected.data))).toBe(true);
        });
    }
}
