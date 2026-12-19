import { readFileSync } from "node:fs";
import { expect, it, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

// Original 1 KiB geometric font: Unicode A is a square, B a triangle;
// Symbol and legacy maps reverse them. No external renderer is used.
const font = new Uint8Array(readFileSync(new URL("./fixtures/encoding-shapes.ttf", import.meta.url)));
const defaults = ["-font", "/font.ttf", "-pointsize", "10", "-size", "12x12", "-background", "white", "-fill", "black"];
const output = ["-depth", "8", "rgb:/out"];

for (const mode of ["sync", "async", "command"] as const) {
    async function run(argv: string[]) {
        const keep = new Uint8Array([9, 8, 7]);
        const files = new Map([["/font.ttf", font], ["/out", keep]]);
        if (mode !== "command") {
            const result = mode === "sync" ? runMagickCliSync(argv, files) : await runMagickCli(argv, files);
            return { ...result, pixels: files.get("/out")! };
        }
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
        const args = createCommandArguments(argv);
        let stderr = "";
        const result = await createMagickCommand({ limits: { maxInputBytes: 65536 } }).execute({
            command: "magick", args: args.args, argumentValues: args, cwd: "/", env: {}, fs,
            signal: new AbortController().signal, stdin: (async function* () {})(),
            stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        });
        return { ...result, stderr, pixels: await readFuseFile(fs, "/out") };
    }

    it(`${mode}: accepts documented encodings without changing image pixels`, async () => {
        for (const encoding of ["Unicode", "Symbol", "AdobeCustom", "AdobeExpert", "AdobeStandard", "AppleRoman", "BIG5", "GB2312", "Latin 2", "None", "SJIScode", "Wansung"]) {
            const result = await run(["-size", "2x2", "xc:#0a141e", "-encoding", encoding, ...output]);
            expect(result.exitCode, result.stderr).toBe(0);
            expect(result.pixels).toEqual(new Uint8Array([10, 20, 30, 10, 20, 30, 10, 20, 30, 10, 20, 30]));
        }
    });

    it.each(["label", "caption", "annotate", "draw"])(`${mode}: selects actual glyphs for %s and restores Unicode defaults`, async kind => {
        const text = (letter: string) => kind === "annotate" ? ["xc:white", "-annotate", "+0+8", letter]
            : kind === "draw" ? ["xc:white", "-draw", `text 0,8 '${letter}'`] : [`${kind}:${letter}`];
        const square = await run([...defaults, ...text("A"), ...output]);
        const triangle = await run([...defaults, ...text("B"), ...output]);
        expect(square.exitCode, square.stderr).toBe(0);
        expect(triangle.exitCode, triangle.stderr).toBe(0);
        expect(square.pixels).not.toEqual(triangle.pixels);
        for (const options of [["-encoding", "Unicode"], ["-encoding", "Symbol", "+encoding"]]) {
            const result = await run([...defaults, ...options, ...text("A"), ...output]);
            expect(result.exitCode, result.stderr).toBe(0);
            expect(result.pixels).toEqual(square.pixels);
        }
        const result = await run([...defaults, "-encoding", "sYmBoL", ...text("A"), ...output]);
        expect(result.exitCode, result.stderr).toBe(0);
        expect(result.pixels).toEqual(triangle.pixels);
    });

    it(`${mode}: snapshots encoding for successive text inputs`, async () => {
        const expected = await run([...defaults, "label:A", "label:B", "label:A", "+append", ...output]);
        const actual = await run([...defaults, "label:A", "-encoding", "Symbol", "label:A", "+encoding", "label:A", "+append", ...output]);
        expect(actual.exitCode, actual.stderr).toBe(0);
        expect(actual.pixels).toEqual(expected.pixels);
    });

    it(`${mode}: diagnoses invalid and unavailable encodings before replacing output`, async () => {
        for (const [argv, message] of [
            [["xc:white", "-encoding", "/out"], "missing argument"],
            [["-encoding", "UTF-8", "xc:white", ...output], "invalid argument for -encoding"],
            [["-encoding", "", "xc:white", ...output], "invalid argument for -encoding"],
            [[...defaults, "-encoding", "AdobeExpert", "label:A", ...output], "font does not support encoding"]
        ] as const) {
            const result = await run([...argv]);
            expect(result.exitCode).not.toBe(0);
            expect(result.stderr).toContain(message);
            expect(result.pixels).toEqual(new Uint8Array([9, 8, 7]));
        }
    });
}

it.each(["AppleRoman", "BIG5", "GB2312", "SJIScode", "Wansung", "Johab"])("selects the %s font map", encoding => {
    const files = new Map([["/font.ttf", font]]);
    const expected = runMagickCliSync([...defaults, "label:B", ...output], files);
    const pixels = files.get("/out");
    const result = runMagickCliSync([...defaults, "-encoding", encoding, "label:A", ...output], files);
    expect(expected.exitCode, expected.stderr).toBe(0);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(files.get("/out")).toEqual(pixels);
});

it("retains caption allocation limits with explicit encoding", () => {
    const files = new Map([["/font.ttf", font], ["/out", new Uint8Array([9])]]);
    const result = runMagickCliSync(["-font", "/font.ttf", "-encoding", "Symbol", "-size", "2000x2000", "caption:A", ...output], files);
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain("pixel limit");
    expect(files.get("/out")).toEqual(new Uint8Array([9]));
});
