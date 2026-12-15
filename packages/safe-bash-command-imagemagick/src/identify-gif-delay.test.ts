import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { expect, it, onTestFinished, vi } from "vitest";
import type { RetainedImageMetadata } from "@poe-code/image-ast/portable";
import { withIdentifyFiles } from "./identify-file.js";
import * as raster from "./image-raster.js";
import { runIdentifyCli } from "./index.js";

// Native ImageMagick: 3x3 red at 100ms, then 1x1 blue at 200ms.
const gif = Buffer.from("R0lGODlhAwADAPAAAP8AAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQACgAAACwAAAAAAwADAAACA4R/BQAh+QQAFAAAACwBAAEAAQABAIAAAP8AAAACAkQBADs=", "base64");

it.each([
    { inputs: ["/input.gif"], expected: "10\n20\n" },
    { inputs: ["/input.gif[1]"], expected: "20\n" },
    { inputs: ["/input.gif[1,0,1]"], expected: "20\n10\n20\n" },
    { inputs: ["/input.gif", "/input.gif"], expected: "10\n20\n10\n20\n" },
    { inputs: ["/input.gif[0]", "/other.gif", "/input.gif[1]"], expected: "10\n10\n20\n20\n" }
])("formats GIF timing without requesting a raster: $inputs", async ({ inputs, expected }) => {
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/input.gif", gif);
    await writeFuseFile(filesystem, "/other.gif", gif);
    const pixels = vi.spyOn(raster, "decodeFileImage").mockImplementation(async () => { throw new Error("timing must not request pixels"); });
    onTestFinished(() => pixels.mockRestore());
    expect(await runIdentifyCli(["-ping", "-format", "%T\\n", ...inputs], { filesystem, cwd: "/" }))
        .toEqual({ exitCode: 0, stdout: expected, stderr: "" });
    expect(pixels).not.toHaveBeenCalled();
    expect(await readFuseFile(filesystem, "/input.gif")).toEqual(new Uint8Array(gif));
});

it("keeps a large declared GIF canvas within metadata storage", async () => {
    // Pillow 11.3.0: valid uniform 4096x4096 GIF, 70ms delay.
    const bytes = readFileSync(new URL("./fixtures/gif-delay-4096.gif", import.meta.url));
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/input.gif", bytes);
    let writes = 0, reads = 0;
    const filesystem = new Proxy(fs, { get(target, key) {
        if (key === "write") return async () => {
            writes++;
            throw new Error("unexpected scratch write");
        };
        if (key === "read") return async (...args: Parameters<typeof target.read>) => { reads++; return target.read(...args); };
        const value = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
    } });
    expect(await runIdentifyCli(["-ping", "-format", "%T\\n", "/input.gif"], { filesystem, cwd: "/" }))
        .toEqual({ exitCode: 0, stdout: "7\n", stderr: "" });
    expect(writes).toBe(0);
    expect(reads).toBeLessThan(100);
    expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name))).toEqual(["input.gif"]);
});

it.each([
    { options: ["+ping"], format: "%T", expected: "1020" },
    { options: ["-ping", "-verbose"], format: "%T", expected: "1020" },
    { options: ["-ping"], format: "%T:%#\\n" }
])("still decodes full inspections and pixel properties: $options $format", async ({ options, format, expected }) => {
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/input.gif", gif);
    const pixels = vi.spyOn(raster, "decodeFileImage");
    onTestFinished(() => pixels.mockRestore());
    const result = await runIdentifyCli([...options, "-format", format, "/input.gif"], { filesystem, cwd: "/" });
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    if (expected !== undefined) expect(result.stdout).toBe(expected);
    else expect(result.stdout.split("\n").slice(0, 2).map(line => line.split(":")[0])).toEqual(["10", "20"]);
    expect(pixels).toHaveBeenCalled();
});

it.each([0, 1, 65535])("preserves %T centiseconds for delay %i", async ticks => {
    const bytes = Buffer.from(gif);
    const control = bytes.indexOf(Buffer.from([33, 249, 4]));
    bytes.writeUInt16LE(ticks, control + 4);
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/input.gif", bytes);
    expect(await runIdentifyCli(["-ping", "-format", "%T", "/input.gif[0]"], { filesystem, cwd: "/" }))
        .toEqual({ exitCode: 0, stdout: String(ticks), stderr: "" });
});

for (const mode of ["success", "callback failure", "cancellation"] as const) {
    it(`owns the delay reader until the retained input closes: ${mode}`, async () => {
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/input.gif", gif);
        const controller = new AbortController(), failure = new Error(mode);
        let delay: RetainedImageMetadata["storedDelay"];
        const run = withIdentifyFiles({ filesystem, cwd: "/" }, undefined, controller.signal, async read => {
            await read("/input.gif", {}, false, async metadata => {
                delay = metadata.storedDelay;
                expect(await delay?.at(0)).toBe(100);
                return "";
            });
            expect(await delay?.at(1)).toBe(200);
            const result = await read("/input.gif", { page: 1 }, false, async metadata => {
                expect(metadata.storedDelay).toBe(delay);
                if (mode === "callback failure") throw failure;
                if (mode === "cancellation") controller.abort(failure);
                return String(await metadata.storedDelay!.at(1));
            });
            if (mode === "callback failure") expect(result).toEqual({ error: failure });
            else expect(result).toMatchObject({ formatted: "200" });
        });
        if (mode === "cancellation") await expect(run).rejects.toBe(failure);
        else await run;
        await expect(delay!.at(0)).rejects.toThrow();
        expect((await readFuseDirectory(filesystem, "/")).map(entry => new TextDecoder().decode(entry.name))).toEqual(["input.gif"]);
    });
}
