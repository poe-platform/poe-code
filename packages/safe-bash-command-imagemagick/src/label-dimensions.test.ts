import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { runMagickCli, runMagickCliSync, createMagickCommand } from "./index.js";

const font = new Uint8Array(readFileSync(new URL("./fixtures/DejaVuSans.ttf", import.meta.url)));

// ImageMagick 7.1.2-35 Q16-HDRI with the checked-in DejaVu Sans 2.37 font.
for (const mode of ["command", "buffered", "sync"] as const) {
    it.each([
        { text: "Fit", size: ["-size", "150x40"], auto: true, hash: "f3f414c0106f33908b1d799a4f159049ed15b3866f2d52301ffb81939766cc38", expected: "150x40" },
        { text: "Banner", size: ["-size", "300x100"], auto: true, hash: "c47d7456f8e7aea11dbeb036d201c7cc218a9adf02953c32661471b9eacabc97", expected: "300x100" },
        { text: "Long Banner", size: ["-size", "80x100"], auto: true, hash: "f9cfa4c013a28bc4a4ca2b8af00a2a248471eb787bcc6e3cd4a6b74e3a988d4d", expected: "80x100" },
        { text: "Fit", size: ["-size", "150x40"], hash: "2392aef22e254533dfe7f118d7b3a86c9aad2babf175a7fcab17a4e2d4d471b1", expected: "150x40" },
        { text: "Hello", size: [], expected: "32x16" },
        { text: "Hello", size: ["-size", "35x"], expected: "35x16" },
        { text: "one two three", size: ["-size", "35x"], expected: "35x5" },
        { text: "a\nb", size: [], expected: "9x31" },
        { text: "Hello", size: ["-size", "35x40"], expected: "35x40" },
        { text: "Hello", size: ["-size", "35"], expected: "35x16" },
        { text: "Hello", size: ["-size", "x40"], expected: "75x40" },
        { text: "Hello", size: ["-size", "0x40"], expected: "75x40" },
        { text: "Hello", size: ["-size", "35x0"], expected: "35x16" },
        { text: "Hello", size: ["-density", "144"], expected: "62x30" },
        { text: "AVj", size: [], expected: "22x16" },
        { text: "Hello", size: ["-size", "35x40", "+size"], expected: "32x16" },
    ])(`${mode}: label $text $size`, async ({ text, size, expected, auto, hash }) => {
        const argv = ["-font", "font.ttf", ...(auto ? [] : ["-pointsize", "12"]), ...size, "label:" + text, "-depth", "8", "-write", "rgba:pixels", "-format", "%wx%h", "info:out"];
        const files = new Map([["font.ttf", font]]);
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await mkdirFusePath(fs, "/work");
        await writeFuseFile(fs, "/work/font.ttf", font);
        let stderr = "";
        const args = createCommandArguments(argv);
        const result = mode === "sync" ? runMagickCliSync(argv, files)
            : mode === "buffered" ? await runMagickCli(argv, files)
            : await createMagickCommand().execute({
                command: "magick", args: args.args, argumentValues: args, cwd: "/work", env: {}, fs:fs,
                signal: new AbortController().signal, stdin: (async function* () {})(),
                stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
            });
        expect(result.exitCode, stderr || ("stderr" in result && typeof result.stderr === "string" ? result.stderr : "")).toBe(0);
        const output = mode === "command" ? await readFuseFile(fs, "/work/out") : files.get("out")!;
        expect(new TextDecoder().decode(output)).toBe(expected);
        const pixels = mode === "command" ? await readFuseFile(fs, "/work/pixels") : files.get("pixels")!;
        if (hash) expect(createHash("sha256").update(pixels).digest("hex")).toBe(hash);
        const rows = text.split("\n").length;
        for (let row = 0; row < rows; row++) {
            const line = pixels.subarray(Math.floor(row * pixels.length / rows), Math.floor((row + 1) * pixels.length / rows));
            expect(line.some(value => value < 255), `line ${row + 1} has visible text`).toBe(true);
        }
    });
}
