import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, it, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";
import { wrapFontCaption } from "./font/caption.js";

const font = new Uint8Array(readFileSync(new URL("./fixtures/DejaVuSans.ttf", import.meta.url)));
// Recorded from the existing FreeType caption renderer with DejaVu Sans 2.37:
// Normal uses a fixed 35x16 canvas; BreakWord uses the previous auto-height layout.
const normalHash = "34a154fcf3e3f098b8bc403c089a26123335942602fcb88d6638af6e20f96d4f";
const brokenHash = "7aad9fc7ac381a17b74d12b22735eb466a8499449f70deb984bc5d8f91aa1795";

for (const mode of ["sync", "command"] as const) {
    it.each([
        { options: ["-word-break", "Normal"], dimensions: "35x16:1", hash: normalHash },
        { options: ["-word-break", "BreakWord"], dimensions: "35x48:3", hash: brokenHash },
        { options: ["-word-break", "bReAkWoRd"], dimensions: "35x48:3", hash: brokenHash },
        { options: ["-word-break", "BreakWord", "+word-break"], dimensions: "35x16:1", hash: normalHash },
        { options: [], dimensions: "35x16:1", hash: normalHash }
    ])(`${mode}: caption word breaking $options`, async ({ options, dimensions, hash }) => {
        const argv = ["-font", "/font.ttf", "-pointsize", "12", "-size", "35x", ...options,
            "caption:abcdefghijk", "-depth", "8", "-write", "rgb:/pixels", "-format", "%wx%h:%[caption:lines]", "info:/out"];
        const files = new Map([["/font.ttf", font]]);
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/font.ttf", font);
        const args = createCommandArguments(argv);
        let stderr = "";
        const result = mode === "sync" ? runMagickCliSync(argv, files) : await createMagickCommand().execute({
            command: "magick", args: args.args, argumentValues: args, cwd: "/", env: {}, fs,
            signal: new AbortController().signal, stdin: (async function* () {})(),
            stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        });
        expect(result.exitCode, stderr || ("stderr" in result ? String(result.stderr) : "")).toBe(0);
        const output = mode === "command" ? await readFuseFile(fs, "/out") : files.get("/out")!;
        const pixels = mode === "command" ? await readFuseFile(fs, "/pixels") : files.get("/pixels")!;
        expect(new TextDecoder().decode(output)).toBe(dimensions);
        expect(createHash("sha256").update(pixels).digest("hex")).toBe(hash);
    });

    it.each(["Bad", "", "BreakWordExtra", undefined])(`${mode}: rejects invalid word breaking %s before replacing output`, async value => {
        const keep = new TextEncoder().encode("KEEP");
        const argv = ["xc:white", "-word-break", ...(value === undefined ? [] : [value]), "/out"];
        const files = new Map([["/out", keep]]);
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/out", keep);
        const args = createCommandArguments(argv);
        let stderr = "";
        const result = mode === "sync" ? runMagickCliSync(argv, files) : await createMagickCommand().execute({
            command: "magick", args: args.args, argumentValues: args, cwd: "/", env: {}, fs,
            signal: new AbortController().signal, stdin: (async function* () {})(),
            stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        });
        expect(result.exitCode).not.toBe(0);
        expect(stderr || ("stderr" in result ? String(result.stderr) : "")).toContain(value === undefined ? "missing argument" : "invalid argument for -word-break");
        expect(mode === "command" ? await readFuseFile(fs, "/out") : files.get("/out")).toEqual(keep);
    });
}

it("applies word breaking only to subsequent captions through the async SDK", async () => {
    const files = new Map([["/font.ttf", font]]);
    const result = await runMagickCli(["-font", "/font.ttf", "-size", "35x", "-word-break", "Normal", "caption:abcdefghijk",
        "-word-break", "BreakWord", "caption:abcdefghijk", "+word-break", "caption:abcdefghijk",
        "-format", "%wx%h:%[caption:lines];", "info:"], files);
    expect(result).toMatchObject({ exitCode: 0, stdout: "35x16:1;35x48:3;35x16:1;", stderr: "" });
});

it.each([
    { text: "abcdefghijk", split: false, lines: ["abcdefghijk"] },
    { text: "abcdefghijk", split: true, lines: ["abcd", "efghij", "k"] },
    { text: "one abcdefghijk two", split: false, lines: ["one", "abcdefghijk", "two"] },
    { text: "one abcdefghijk two", split: true, lines: ["one", "abcd", "efghij", "k two"] },
    { text: "a\n\nb\n", split: true, lines: ["a", "", "b", ""] }
])("lays out $text with split=$split", ({ text, split, lines }) => {
    expect(wrapFontCaption(font, text, 35, 12, 72, 1, undefined, split)).toEqual(lines);
});

it("honors BreakWord with a fixed caption height", () => {
    const files = new Map([["/font.ttf", font]]);
    const result = runMagickCliSync(["-font", "/font.ttf", "-size", "35x48", "-word-break", "BreakWord",
        "caption:abcdefghijk", "-depth", "8", "rgb:/out"], files);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(createHash("sha256").update(files.get("/out")!).digest("hex")).toBe(brokenHash);
});

it("cancels caption layout", () => {
    const controller = new AbortController();
    controller.abort(new Error("cancelled caption"));
    expect(() => wrapFontCaption(font, "abcdef", 35, 12, 72, 1, controller.signal, true)).toThrow("cancelled caption");
});

it("bounds caption pixels and preserves the destination", () => {
    const keep = new Uint8Array([1, 2, 3]);
    const files = new Map([["/out", keep]]);
    const result = runMagickCliSync(["-size", "100x", "-word-break", "BreakWord", `caption:${"a\n".repeat(1000)}`, "/out"], files);
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain("pixel limit");
    expect(files.get("/out")).toEqual(keep);
});

it("retains recorded ImageMagick pixels for explicit caption lines", () => {
    // ImageMagick 7.1.2-35 Q16-HDRI reference already recorded in caption-input.test.ts.
    const files = new Map([["/font.ttf", font]]);
    const result = runMagickCliSync(["-font", "/font.ttf", "-pointsize", "12", "-size", "35x64",
        "-word-break", "BreakWord", "caption:a\nb", "-depth", "8", "rgb:/out"], files);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(createHash("sha256").update(files.get("/out")!).digest("hex"))
        .toBe("8a5550b7a6e4860c53658025a094fc740ad702d408c3cbcafa14a4f32cd1a361");
});
