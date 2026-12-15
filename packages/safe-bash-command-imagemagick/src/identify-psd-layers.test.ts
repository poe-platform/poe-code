import { readFileSync } from "node:fs";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished, vi } from "vitest";
import * as imageRaster from "./image-raster.js";
import { runIdentifyCli, runIdentifyCliSync } from "./index.js";
import native from "./fixtures/identify-psd/native.json" with { type: "json" };

for (const { file, stdout } of native.cases) for (const ping of [true, false]) {
    it.each(["retained", "buffered", "sync"])(`enumerates every ${file} image (ping=${ping}, %s)`, async route => {
        const bytes = readFileSync(new URL(`./fixtures/identify-psd/${file}`, import.meta.url));
        const files = new Map([[file, bytes]]), fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, `/${file}`, bytes);
        const open = vi.spyOn(fs, "open"), release = vi.spyOn(fs, "release");
        const args = [...(ping ? ["-ping"] : []), "-format", "%w %h %X %Y %z\\n", file];
        const result = route === "sync" ? runIdentifyCliSync(args, files)
            : await runIdentifyCli(args, route === "retained" ? { filesystem: fs, cwd: "/" } : files);
        expect(result).toEqual({ exitCode: 0, stdout, stderr: "" });
        if (route === "retained") {
            expect(open).toHaveBeenCalledOnce();
            expect(release).toHaveBeenCalledOnce();
            expect(bytes.equals(await readFuseFile(fs, `/${file}`))).toBe(true);
        }
    });
}

it.each(["", "[0-9]", "[9,0,9]", "[-1]", "[0,0]"])("preserves PSD source, scene and list numbering for %s", async selector => {
    const file = "psd-var-psb-16-rgba.psb", bytes = readFileSync(new URL(`./fixtures/identify-psd/${file}`, import.meta.url));
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, `/${file}`, bytes);
    const pages = selector === "[9,0,9]" ? [9, 0, 9] : selector === "[-1]" ? [9] : selector === "[0,0]" ? [0, 0] : [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
    const operand = file + selector;
    const stdout = pages.map((page, index) => `${operand} ${file} ${selector === "[0,0]" ? index : page} ${index} ${pages.length}\n`).join("");
    expect(await runIdentifyCli(["-ping", "-format", "%M %i %s %p %n\\n", operand], { filesystem: fs, cwd: "/" }))
        .toEqual({ exitCode: 0, stdout, stderr: "" });
});

it("rejects a PSD layer beyond the composite and layer list", () => {
    const file = "psd-layers-10.psd", bytes = readFileSync(new URL(`./fixtures/identify-psd/${file}`, import.meta.url));
    const result = runIdentifyCliSync(["-ping", "-format", "%w %h\\n", file + "[10]"], new Map([[file, bytes]]));
    expect(result).toMatchObject({ exitCode: 1, stdout: "" });
    expect(result.stderr).toContain("invalid image index 10");
});

it("enumerates retained PSD layers in ping mode without decoding any raster", async () => {
    const file = "psd-var-psb-16-rgba.psb", bytes = readFileSync(new URL(`./fixtures/identify-psd/${file}`, import.meta.url));
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, `/${file}`, bytes);
    const decode = vi.spyOn(imageRaster, "decodeFileImage");
    onTestFinished(() => decode.mockRestore());
    const args = ["-format", "%w %h %X %Y %z\\n", file];
    const expected = { exitCode: 0, stdout: native.cases.find(entry => entry.file === file)!.stdout, stderr: "" };
    expect(await runIdentifyCli(["-ping", ...args], { filesystem: fs, cwd: "/" })).toEqual(expected);
    expect(decode).not.toHaveBeenCalled();
    expect(await runIdentifyCli(args, { filesystem: fs, cwd: "/" })).toEqual(expected);
    expect(decode).toHaveBeenCalledTimes(10);
});

it("releases the retained PSD input when cancelled between emitted layers", async () => {
    const file = "psd-layers-10.psd", bytes = readFileSync(new URL(`./fixtures/identify-psd/${file}`, import.meta.url));
    const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("stop PSD layers");
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, `/${file}`, bytes);
    const open = vi.spyOn(fs, "open"), release = vi.spyOn(fs, "release");
    let lines = 0;
    await expect(runIdentifyCli(["-ping", file], { filesystem: fs, cwd: "/", stdout: { async write() {
        if (++lines === 2) controller.abort(reason);
    } } }, undefined, controller.signal)).rejects.toBe(reason);
    expect(lines).toBe(2);
    expect(open).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledOnce();
    expect(bytes.equals(await readFuseFile(fs, `/${file}`))).toBe(true);
});
