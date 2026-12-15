import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { readFileSync } from "node:fs";
import { expect, it, onTestFinished, vi } from "vitest";
import * as raster from "./image-raster.js";
import { createIdentifyCommand, runIdentifyCli } from "./index.js";

const header = Buffer.from("47494638396102000100800000ff0000000000", "hex");
const frame = Buffer.from("21f90400070000002c0000000002000100000202040a00", "hex");
// Recorded native semantics: absent GCE inherits disposal; an explicit zero resets it.
const methods = [undefined, 2, undefined, 3, 1, 0, undefined, 2, 3, 1];
const names = ["Undefined", "Background", "Background", "Previous", "None", "Undefined", "Undefined", "Background", "Previous", "None"];
const animation = Buffer.concat([header, ...methods.map(disposal => {
    const bytes = Buffer.from(frame);
    if (disposal === undefined) return bytes.subarray(8);
    bytes[3] = disposal << 2;
    return bytes;
}), Buffer.from([59])]);

it.each([
    { selector: "", pages: methods.map((_, index) => index) },
    { selector: "[3]", pages: [3] },
    { selector: "[2,3,0,6,4,2]", pages: [2, 3, 0, 6, 4, 2] }
])("reads per-frame GIF disposal without decoding: $selector", async ({ selector, pages }) => {
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/input.gif", animation);
    const pixels = vi.spyOn(raster, "decodeFileImage");
    onTestFinished(() => pixels.mockRestore());
    expect(await runIdentifyCli(["-ping", "-format", "%D\\n", `/input.gif${selector}`], { filesystem, cwd: "/" }))
        .toEqual({ exitCode: 0, stdout: pages.map(page => names[page] + "\n").join(""), stderr: "" });
    expect(pixels.mock.calls.length).toBe(0);
});

it.each([
    { format: "%D\\n", expected: "Background\n" },
    { format: "%T\\n", expected: "7\n" },
    { format: "%w %h\\n", expected: "4096 4096\n" }
])("keeps large-canvas GIF ping within metadata storage: $format", async ({ format, expected }) => {
    // Valid Pillow 11.3.0 4096x4096 uniform GIF; only the GCE disposal bits change.
    const bytes = readFileSync(new URL("./fixtures/gif-delay-4096.gif", import.meta.url));
    const control = bytes.indexOf(Buffer.from([33, 249, 4]));
    expect(control).toBeGreaterThan(0);
    bytes[control + 3] = (bytes[control + 3]! & ~28) | 8;
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/input.gif", bytes);
    const read = vi.spyOn(fs, "read"), open = vi.spyOn(fs, "open"), release = vi.spyOn(fs, "release");
    // Fail on the first attempted spill so a regression does not decode 64 MiB.
    const write = vi.spyOn(fs, "write").mockRejectedValue(new Error("unexpected raster scratch write"));
    const argumentValues = createCommandArguments(["-ping", "-format", format, "/input.gif"]);
    let stdout = "", stderr = "";
    const result = await createIdentifyCommand().execute({
        command: "identify", args: argumentValues.args, argumentValues, fs, cwd: "/", env: {},
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write(data) { stdout += new TextDecoder().decode(data); } },
        stderr: { async write(data) { stderr += new TextDecoder().decode(data); } }
    });
    expect({ ...result, stdout, stderr }).toEqual({ exitCode: 0, stdout: expected, stderr: "" });
    expect(write).not.toHaveBeenCalled();
    expect(read.mock.calls.length).toBeLessThan(100);
    expect(read.mock.calls.reduce((sum, call) => sum + call[3], 0)).toBeLessThan(bytes.length * 8);
    expect(open).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledOnce();
    expect(await readFuseFile(fs, "/input.gif")).toEqual(new Uint8Array(bytes));
    expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name))).toEqual(["input.gif"]);
});

it.each(["+ping", "-ping"])("preserves pixel-dependent formatting with %s", async option => {
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/input.gif", animation);
    const pixels = vi.spyOn(raster, "decodeFileImage");
    onTestFinished(() => pixels.mockRestore());
    const result = await runIdentifyCli([option, "-format", "%D:%#\\n", "/input.gif[3]"], { filesystem, cwd: "/" });
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    expect(result.stdout).toMatch(/^Previous:[0-9a-f]{64}\n$/);
    expect(pixels).toHaveBeenCalled();
});

it.each(["cancellation", "revision"])("checks %s during disposal inspection and closes the input", async mode => {
    const filesystem = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel disposal read");
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/input.gif", animation);
    const open = vi.spyOn(filesystem, "open"), release = vi.spyOn(filesystem, "release");
    let changed = false;
    if (mode === "revision") {
        const read = filesystem.read.bind(filesystem);
        vi.spyOn(filesystem, "read").mockImplementation(async (...args) => {
            const bytes = await read(...args);
            if (!changed) {
                changed = true;
                await writeFuseFile(filesystem, "/input.gif", Buffer.concat([header, frame, Buffer.from([59])]));
            }
            return bytes;
        });
    }
    const result = runIdentifyCli(["-ping", "-format", "%D\\n", "/input.gif"], {
        filesystem, cwd: "/", stdout: { async write() {
            if (changed) return;
            changed = true;
            controller.abort(reason);
        } }
    }, undefined, controller.signal);
    if (mode === "cancellation") await expect(result).rejects.toBe(reason);
    else await expect(result).rejects.toMatchObject({ code: "EAGAIN" });
    expect(open.mock.calls.length).toBeGreaterThan(0);
    expect(release.mock.calls.length).toBe(open.mock.calls.length);
});

it("keeps disposal metadata after a selected input is followed by the whole animation", async () => {
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/input.gif", animation);
    const pixels = vi.spyOn(raster, "decodeFileImage");
    onTestFinished(() => pixels.mockRestore());
    expect(await runIdentifyCli(["-ping", "-format", "%D\\n", "/input.gif[3]", "/input.gif"], { filesystem, cwd: "/" }))
        .toEqual({ exitCode: 0, stdout: ["Previous", ...names].join("\n") + "\n", stderr: "" });
    expect(pixels.mock.calls.length).toBe(0);
});
