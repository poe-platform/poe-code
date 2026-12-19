import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { inflateSync } from "node:zlib";
import { createCommandArguments } from "safe-bash-contracts";
import reference from "./text-page-reference.json" with { type: "json" };
import { expect, it, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { runMagickCli, runMagickCliSync, createMagickCommand } from "./index.js";

const font = new Uint8Array(readFileSync(new URL("./fixtures/DejaVuSans.ttf", import.meta.url)));
const text = new TextEncoder().encode("AB\nCD\n");
const settings = ["-font", "/font.ttf", "-pointsize", "12", "-background", "white", "-fill", "black", "-size", "64x48", "-page", "64x48+0+0"];

// ImageMagick 7.1.2-35 Q16-HDRI, recorded with the checked-in DejaVu Sans font.
it.each(["sync", "buffered", "retained"].flatMap(mode => [
    { mode, name: "multiple lines", input: text, width: 64 },
    { mode, name: "one line", input: new TextEncoder().encode("AB\n"), width: 64 },
    { mode, name: "clips long lines without caption wrapping", input: text, width: 12 }
]))("renders $name through the $mode API", async ({ mode, name, input, width }) => {
    const files = new Map([["/font.ttf", font], ["/text.txt", input]]);
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
    const args = [...settings, "-page", `${width}x48+0+0`, "TEXT:/text.txt", "-depth", "8", "-write", "rgba:/out", "-format", "%m:%wx%h", "info:"];
    const result = mode === "sync" ? runMagickCliSync(args, files) : await runMagickCli(args, mode === "retained" ? { filesystem: fs, cwd: "/" } : files);
    expect(result).toEqual({ exitCode: 0, stdout: `TEXT:${width}x48`, stderr: "" });
    const pixels = mode === "retained" ? await readFuseFile(fs, "/out") : files.get("/out")!;
    const gray = inflateSync(Buffer.from(reference.grayDeflate, "base64"));
    const expected = Uint8Array.from({ length: width * 48 * 4 }, (_, i) => {
        const x = Math.floor(i / 4) % width, y = Math.floor(i / 4 / width);
        return i % 4 === 3 || name === "one line" && y >= 15 ? 255 : gray[y * 64 + x]!;
    });
    expect(pixels).toEqual(expected);
    if (name === "multiple lines") expect(createHash("sha256").update(pixels).digest("hex")).toBe(reference.rgbaSha256);
});

for (const retained of [false, true]) {
    it.each([
        { name: "missing text", args: ["text:/missing"], error: "unable to open image" },
        { name: "missing font", args: ["-font", "/missing", "text:/text.txt"], error: "unable to read font" },
        { name: "invalid font", args: ["-font", "/text.txt", "text:/text.txt"], error: "unable to read font" },
        { name: "unsupported native selector", args: ["-text-font", "/font.ttf", "text:/text.txt"], error: "unrecognized option" },
        { name: "page pixels", args: ["-page", "1048577x1+0+0", "text:/text.txt"], error: "text page exceeds pixel limit" },
        { name: "cumulative page pixels", args: ["-page", "1000x1000+0+500", "text:/text.txt"], error: "text pages exceed pixel limit" },
        { name: "page count", args: ["-page", "1x1+0+0", "text:/many"], error: "text pages exceed pixel limit" },
        { name: "text bytes", args: ["text:/large"], error: "font text exceeds layout limit" },
        { name: "font bytes", args: ["-font", "/huge-font", "text:/text.txt"], error: "font exceeds memory limit" },
        { name: "caller width limit", args: ["-limit", "width", "32", "text:/text.txt"], error: "width resource limit" },
        { name: "caller page count", args: ["-limit", "list-length", "1", "-page", "64x32+0+0", "text:/text.txt"], error: "list-length resource limit" }
    ])(`rejects $name before publishing (retained=${retained})`, async ({ args, error }) => {
        const files = new Map([["/font.ttf", font], ["/text.txt", text], ["/many", new TextEncoder().encode("A\n".repeat(257))],
            ["/large", new Uint8Array(65537)], ["/huge-font", new Uint8Array(16 * 1024 * 1024 + 1)], ["/out", new TextEncoder().encode("KEEP")]]);
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        if (retained) for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
        const result = await runMagickCli([...settings, ...args, "rgba:/out"], retained ? { filesystem: fs, cwd: "/" } : files);
        expect(result.exitCode).not.toBe(0);
        expect(result.stderr).toContain(error);
        expect(new TextDecoder().decode(retained ? await readFuseFile(fs, "/out") : files.get("/out"))).toBe("KEEP");
    });

    it(`paginates and selects TEXT frames, supports stdin and default geometry (retained=${retained})`, async () => {
        const files = new Map([["/font.ttf", font], ["/text.txt", text]]);
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
        const input = retained ? { filesystem: fs, cwd: "/" } : files;
        for (const [args, stdout] of [
            [[...settings, "-page", "64x32+0+0", "text:/text.txt", "-format", "%s/%n:%wx%h;", "info:"], "0/2:64x32;1/2:64x32;"],
            [[...settings, "-page", "64x32+0+0", "text:/text.txt[1]", "-format", "%s/%n:%wx%h;", "info:"], "1/1:64x32;"],
            [[...settings, "text:-", "-format", "%wx%h", "info:"], "64x48"],
            [["-font", "/font.ttf", "-size", "10x10", "text:/text.txt", "-format", "%wx%h", "info:"], "612x792"]
        ] as const) expect(await runMagickCli(args, input, text)).toEqual({ exitCode: 0, stdout, stderr: "" });
    });
}

it("charges text and font bytes cumulatively and accepts the exact boundary", async () => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/text.txt", text);
    await writeFuseFile(fs, "/font.ttf", font);
    const total = text.length + font.length, writes: Uint8Array[] = [], checks: number[] = [];
    const context = {
        command: "magick", args: createCommandArguments([...settings, "text:/text.txt", "-format", "%wx%h", "info:"]).args,
        cwd: "/", env: {}, fs, stdin: (async function* () {})(), signal: new AbortController().signal,
        stdout: { async write(bytes: Uint8Array) { writes.push(bytes); } }, stderr: { async write() {} },
        inputBudget: { maxBytes: total, check(bytes: number) { checks.push(bytes); if (bytes > total) throw new Error("caller input budget"); } }
    };
    await expect(createMagickCommand({ limits: { maxInputBytes: total - 1 } }).execute(context)).rejects.toThrow("input byte limit");
    expect(writes).toEqual([]);
    const failure = new Error("caller input budget");
    await expect(createMagickCommand().execute({ ...context, inputBudget: { maxBytes: total - 1, check(bytes) { if (bytes > total - 1) throw failure; } } })).rejects.toBe(failure);
    expect(writes).toEqual([]);
    expect(await createMagickCommand({ limits: { maxInputBytes: total } }).execute(context)).toEqual({ exitCode: 0 });
    expect(checks.at(-1)).toBe(total);
    expect(Buffer.concat(writes).toString()).toBe("64x48");
});
