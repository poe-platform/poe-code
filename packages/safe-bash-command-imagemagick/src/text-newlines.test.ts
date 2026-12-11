import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { decodeImage } from "@poe-code/image-ast";

import { onTestFinished, expect, it } from "vitest";
import { runMagickCli, runMagickCliSync } from "./index.js";

const font = new Uint8Array(readFileSync(new URL("./fixtures/DejaVuSans.ttf", import.meta.url)));

for (const mode of ["sync", "buffered", "retained"] as const) {
    async function render(args: string[]) {
        const files = new Map([["font.ttf", font]]), fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/font.ttf", font);
        const argv = ["-font", "font.ttf", "-pointsize", "12", ...args, "-write", "out.png", "-format", "%wx%h|%f|%[label]|%[caption]|%[caption:lines]", "info:"];
        const result = mode === "sync" ? runMagickCliSync(argv, files)
            : await runMagickCli(argv, mode === "buffered" ? files : { filesystem: fs, cwd: "/" });
        expect(result.exitCode, result.stderr).toBe(0);
        return { image: decodeImage(mode === "retained" ? await readFuseFile(fs, "/out.png") : files.get("out.png")!), info: result.stdout };
    }

    // Dimensions and properties checked against ImageMagick 7.1.2-35 with DejaVu Sans.
    for (const kind of ["label", "caption"] as const) {
        it.each([
            { text: "a\\nb", decoded: "a\nb", width: 9, height: 31, lines: 2 },
            { text: "a\\n\\nb", decoded: "a\n\nb", width: 9, height: 46, lines: 3 },
            { text: "a\\n", decoded: "a\n", width: 9, height: 31, lines: 2 },
            { text: "a\\n\\n", decoded: "a\n\n", width: 9, height: 46, lines: 3 },
        ])(`${mode}: ${kind} decodes $text before measuring and rendering`, async ({ text, decoded, width, height, lines }) => {
            const options = kind === "caption" ? ["-size", "100x"] : [];
            const actual = await render([...options, `${kind}:${text}`]);
            const literal = await render([...options, `${kind}:${decoded}`]);
            expect([actual.image.width, actual.image.height]).toEqual(kind === "label" ? [width, height] : [100, lines * 16]);
            expect(actual.image.data).toEqual(literal.image.data);
            expect(actual.info).toBe(kind === "label" ? `${width}x${height}|${text}|${decoded}||` : `100x${lines * 16}|${text}||${decoded}|${lines}`);
        });

        it(`${mode}: ${kind} consumes escaped backslashes only once`, async () => {
            const text = "a\\\\nb";
            const actual = await render([...(kind === "caption" ? ["-size", "100x"] : []), `${kind}:${text}`]);
            expect([actual.image.width, actual.image.height]).toEqual([kind === "label" ? 28 : 100, 16]);
            expect(actual.info).toBe(kind === "label" ? `28x16|${text}|a\\nb||` : `100x16|${text}||a\\nb|1`);
        });
    }

    it.each([[], ["-gravity", "center"], ["-density", "144"], ["-fill", "none", "-stroke", "red"], ["-undercolor", "yellow"]].map(settings => ({ settings })))(`${mode}: annotation stacks escaped and literal lines ($settings)`, async ({ settings }) => {
        const options = ["-size", "200x100", "xc:white", ...settings, "-annotate", "+20+30"];
        const actual = await render([...options, "a\\nb"]);
        const literal = await render([...options, "a\nb"]);
        expect(actual.image.data).toEqual(literal.image.data);
        // The green channel detects black/red ink without counting yellow undercolor.
        const occupiedRows = (image: typeof actual.image) => Array.from({ length: image.height }, (_, y) => y)
            .filter(y => image.data.subarray(y * image.width * 4, (y + 1) * image.width * 4).some((value, index) => index % 4 === 1 && value !== 255));
        const rows = occupiedRows(actual.image), single = occupiedRows((await render([...options, "ab"])).image);
        expect(rows.length).toBeGreaterThan(single.length);
        expect(rows.at(-1)! - rows[0]!).toBeGreaterThan(single.at(-1)! - single[0]!);
        expect(rows.some((y, index) => index > 0 && y > rows[index - 1]! + 1)).toBe(true);
    });
}
