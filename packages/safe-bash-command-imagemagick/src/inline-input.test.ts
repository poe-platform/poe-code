import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts";
import { expect, it, onTestFinished } from "vitest";
import { createMagickCommand, runConvertCli, runConvertCliSync } from "./index.js";
import fixture from "./fixtures/inline-input.json" with { type: "json" };

const png = Uint8Array.from(Buffer.from(fixture.png, "hex"));
const uri = new TextEncoder().encode(fixture.uri);
const rgba = Uint8Array.from(Buffer.from(fixture.rgba, "hex"));
for (const retained of [false, true]) {
    for (const input of ["INLINE:/png-inline.txt", `inline:${fixture.uri}`, "/a.png"]) {
        it(`reads exact PNG pixels from ${input.slice(0, 35)}, retained=${retained}`, async () => {
            const files = new Map([["/a.png", png], ["/png-inline.txt", uri]]);
            const filesystem = createMemoryFuseFileSystem();
            onTestFinished(() => filesystem.destroy());
            for (const [path, bytes] of files) await writeFuseFile(filesystem, path, bytes);
            const result = await runConvertCli([input, "-depth", "8", "RGBA:/out.raw"], retained ? { filesystem, cwd: "/" } : files);
            expect(result).toMatchObject({ exitCode: 0, stderr: "", stdout: "" });
            expect(retained ? await readFuseFile(filesystem, "/out.raw") : files.get("/out.raw")).toEqual(rgba);
            expect(retained ? await readFuseFile(filesystem, "/png-inline.txt") : files.get("/png-inline.txt")).toEqual(uri);
        });
    }
}
it("reads INLINE PNG through the synchronous SDK", () => {
    const files = new Map([["/png-inline.txt", uri]]);
    expect(runConvertCliSync(["inline:/png-inline.txt", "-depth", "8", "RGBA:/out.raw"], files).exitCode).toBe(0);
    expect(files.get("/out.raw")).toEqual(rgba);
});
for (const literal of [false, true]) {
    for (const extra of [-1, 0]) {
        it(`charges encoded and decoded INLINE input cumulatively, literal=${literal}, extra=${extra}`, async () => {
            const fs = createMemoryFuseFileSystem();
            onTestFinished(() => fs.destroy());
            await writeFuseFile(fs, "/inline.txt", uri);
            await writeFuseFile(fs, "/a.png", png);
            const input = literal ? `inline:${fixture.uri}` : "INLINE:/inline.txt";
            const limit = uri.length + png.length * 2 + extra;
            const checks: number[] = [], output: Uint8Array[] = [];
            const run = createMagickCommand({ limits: { maxInputBytes: limit } }).execute({
                command: "magick", args: createCommandArguments(["/a.png", input, "-depth", "8", "RGBA:-"]).args,
                cwd: "/", env: {}, fs, stdin: (async function* () {})(), signal: new AbortController().signal,
                stdout: { async write(bytes) { output.push(bytes); } }, stderr: { async write() {} },
                inputBudget: { maxBytes: limit, check(bytes) { checks.push(bytes); } }
            });
            if (extra) {
                await expect(run).rejects.toThrow(/input byte limit/);
                expect(output).toEqual([]);
            } else {
                expect(await run).toEqual({ exitCode: 0 });
                expect(checks.at(-1)).toBe(limit);
                expect(Buffer.concat(output)).toEqual(Buffer.concat([rgba, rgba]));
            }
        });
    }
}
for (const retained of [false, true]) {
    for (const data of ["data:image/x-portable-anymap;base64,UDc=", "https://example.com/a.png", "data:image/png;base64,", fixture.uri.slice(0, -1), fixture.uri.slice(0, 80) + "!" + fixture.uri.slice(81)]) {
        it(`rejects unsupported or malformed INLINE input ${data.slice(0, 45)}, retained=${retained}`, async () => {
            const filesystem = createMemoryFuseFileSystem();
            onTestFinished(() => filesystem.destroy());
            const files = new Map([["/inline.txt", new TextEncoder().encode(data)]]);
            await writeFuseFile(filesystem, "/inline.txt", files.get("/inline.txt")!);
            const run = runConvertCli(["inline:/inline.txt", "RGBA:/out.raw"], retained ? { filesystem, cwd: "/" } : files);
            if (retained) await expect(run).rejects.toThrow();
            else expect((await run).exitCode).toBe(1);
            expect(files.has("/out.raw")).toBe(false);
            if (retained) await expect(readFuseFile(filesystem, "/out.raw")).rejects.toThrow();
        });
    }
}

import { withImageInputs } from "./image-input.js";
it("decodes bounded chunks across base64 boundaries and accepts a local trailing newline", async () => {
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    const bytes = new Uint8Array(65537);
    bytes.set(png);
    for (let index = png.length; index < bytes.length; index++) bytes[index] = index % 251;
    const data = new TextEncoder().encode("data:image/png;base64," + Buffer.from(bytes).toString("base64") + "\n");
    await writeFuseFile(filesystem, "/inline.txt", data);
    const read = filesystem.read.bind(filesystem);
    filesystem.read = async (...args) => {
        expect(args[3]).toBeLessThanOrEqual(16384);
        return read(...args);
    };
    let charged = 0;
    await withImageInputs({ filesystem, cwd: "/", inputBudget: { check(total) { charged = total; } } }, undefined, new AbortController().signal, async read => {
        await read("INLINE:/inline.txt", async source => {
            expect(source.size).toBe(bytes.length);
            expect(charged).toBe(data.length + bytes.length);
            expect(await source.read(12287, 32769)).toEqual(bytes.subarray(12287, 45056));
            expect(await source.read(bytes.length - 2, 2)).toEqual(bytes.subarray(-2));
        });
    });
    expect(charged).toBe(data.length + bytes.length);
});
