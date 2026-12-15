import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { expect, it, onTestFinished, vi } from "vitest";
import * as raster from "./image-raster.js";
import { createIdentifyCommand, runIdentifyCli } from "./index.js";

// ImageMagick 7.1.2-37 lossless red/blue frames assembled by webpmux with
// +70+0+0+0-b and +130+0+0+0-b. Native identify reports 70/130 ticks at 1000 Hz.
// The 240-byte animation has two full 1024x1024 frames, large enough to spill
// decoded pixels to scratch. Keep the smaller equivalent for decoding controls.
const large = Buffer.from("UklGRugAAABXRUJQVlA4WAoAAAACAAAA/wMA/wMAQU5JTQYAAAD/////AABBTk1GWgAAAAAAAAAAAP8DAP8DAEYAAAJWUDhMQgAAAC//w/8ABxD9j/4HBALJ/uYTFNH/jP/85z//+c9//vOf//znP//5z3/+85///Oc///nPf/7zn//85z//+c9//vN/A0FOTUZaAAAAAAAAAAAA/wMA/wMAggAAAlZQOExCAAAAL//D/wAHENH//gcEAsn+5hMU0f+M//znP//5z3/+85///Oc///nPf/7zn//85z//+c9//vOf//znP//5z3/+838D", "base64");
const small = Buffer.from("UklGRoQAAABXRUJQVlA4WAoAAAACAAAAHwAAHwAAQU5JTQYAAAD/////AABBTk1GKAAAAAAAAAAAAB8AAB8AAEYAAAJWUDhMDwAAAC8fwAcABxD9j/4HIqL/AQBBTk1GKAAAAAAAAAAAAB8AAB8AAIIAAAJWUDhMDwAAAC8fwAcABxDR//4HIqL/AQA=", "base64");

it.each([
    { selector: "[0]", expected: "70\n" },
    { selector: "[1]", expected: "130\n" },
    { selector: "[0-1]", expected: "70\n130\n" },
    { selector: "[1,0,1]", expected: "130\n70\n130\n" }
])("reads large WebP ping delays from metadata without raster storage: $selector", async ({ selector, expected }) => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/input.webp", large);
    const read = vi.spyOn(fs, "read"), open = vi.spyOn(fs, "open"), release = vi.spyOn(fs, "release");
    // Fail immediately if the regression returns, rather than decoding megabytes.
    const write = vi.spyOn(fs, "write").mockRejectedValue(new Error("unexpected raster scratch write"));
    const pixels = vi.spyOn(raster, "decodeFileImage");
    onTestFinished(() => pixels.mockRestore());
    const argumentValues = createCommandArguments(["-ping", "-format", "%T\\n", `/input.webp${selector}`]);
    let stdout = "", stderr = "";
    const result = await createIdentifyCommand().execute({
        command: "identify", args: argumentValues.args, argumentValues, fs, cwd: "/", env: {},
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    expect(pixels).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
    expect({ ...result, stdout, stderr }).toEqual({ exitCode: 0, stdout: expected, stderr: "" });
    expect(read.mock.calls.reduce((sum, call) => sum + call[3], 0)).toBeLessThanOrEqual(large.length * 2);
    expect(read.mock.calls.length).toBeLessThanOrEqual(2);
    expect(open).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledOnce();
    expect(await readFuseFile(fs, "/input.webp")).toEqual(new Uint8Array(large));
    expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name))).toEqual(["input.webp"]);
});

it.each([
    { options: ["+ping"], format: "%T\\n", expected: "70\n130\n" },
    { options: ["-ping", "-verbose"], format: "%T\\n", expected: "70\n130\n" },
    { options: ["-ping"], format: "%T:%#\\n" }
])("preserves WebP decoding when pixels are required: $options $format", async ({ options, format, expected }) => {
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/input.webp", small);
    const pixels = vi.spyOn(raster, "decodeFileImage");
    onTestFinished(() => pixels.mockRestore());
    const result = await runIdentifyCli([...options, "-format", format, "/input.webp[0-1]"], { filesystem, cwd: "/" });
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    if (expected !== undefined) expect(result.stdout).toBe(expected);
    else expect(result.stdout.trimEnd().split("\n").map(line => line.split(":")[0])).toEqual(["70", "130"]);
    expect(pixels).toHaveBeenCalled();
});

it.each(["cancellation", "revision"])("checks %s during WebP ping metadata reads and closes the input", async mode => {
    const filesystem = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel delay read");
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/input.webp", large);
    const open = vi.spyOn(filesystem, "open"), release = vi.spyOn(filesystem, "release"), read = filesystem.read.bind(filesystem);
    vi.spyOn(filesystem, "read").mockImplementation(async (...args) => {
        const bytes = await read(...args);
        if (mode === "cancellation") controller.abort(reason);
        else await writeFuseFile(filesystem, "/input.webp", small);
        return bytes;
    });
    const result = runIdentifyCli(["-ping", "-format", "%T\\n", "/input.webp[0-1]"], {
        filesystem, cwd: "/"
    }, undefined, controller.signal);
    if (mode === "cancellation") await expect(result).rejects.toBe(reason);
    else await expect(result).rejects.toMatchObject({ code: "EAGAIN" });
    expect(release.mock.calls.length).toBe(open.mock.calls.length);
});
