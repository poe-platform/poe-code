import { deflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished, vi } from "vitest";
import { makeChunk, PNG_SIGNATURE } from "../tests/png-chunk.js";
import * as apng from "./apng-input.js";
import { runIdentifyCli } from "./index.js";
import { withIdentifyFiles } from "./identify-file.js";

function animation(count = 100) {
    const header = Buffer.alloc(13);
    header.writeUInt32BE(1); header.writeUInt32BE(1, 4); header[8] = 8; header[9] = 6;
    const control = Buffer.alloc(8); control.writeUInt32BE(count);
    const chunks: Uint8Array[] = [PNG_SIGNATURE, makeChunk("IHDR", header), makeChunk("acTL", control)];
    let sequence = 0;
    for (let index = 0; index < count; index++) {
        const frame = Buffer.alloc(26);
        frame.writeUInt32BE(sequence++); frame.writeUInt32BE(1, 4); frame.writeUInt32BE(1, 8);
        frame.writeUInt16BE(index + 1, 20); frame.writeUInt16BE(100, 22);
        chunks.push(makeChunk("fcTL", frame));
        const value = index % 2 ? 0 : 255;
        const pixels = deflateSync(Uint8Array.of(0, value, value, value, 255));
        const prefix = Buffer.alloc(4); prefix.writeUInt32BE(sequence);
        if (index) sequence++;
        chunks.push(makeChunk(index ? "fdAT" : "IDAT", index ? Buffer.concat([prefix, pixels]) : pixels));
    }
    chunks.push(makeChunk("IEND", new Uint8Array()));
    return Buffer.concat(chunks);
}

it.each(["file", "stdin"])("decodes an APNG above the input window once for all pixel statistics (%s)", async route => {
    const bytes = animation(), fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    expect(bytes.length).toBeGreaterThan(4096);
    await writeFuseFile(fs, "/input.png", bytes);
    const read = vi.spyOn(fs, "read"), open = vi.spyOn(fs, "open"), release = vi.spyOn(fs, "release");
    const original = apng.readApng;
    let frames = 0;
    const decode = vi.spyOn(apng, "readApng").mockImplementation((source, storage, signal, visit) => original(source, storage, signal, async (...args) => {
        frames++;
        await visit(...args);
    }));
    onTestFinished(() => decode.mockRestore());
    const charges: number[] = [];
    expect(await runIdentifyCli(["-format", "%s %w %h %n %T %[fx:mean.r] %[fx:mean.g] %[fx:mean.b];", `APNG:${route === "stdin" ? "-" : "/input.png"}`], {
        filesystem: fs, cwd: "/", inputBudget: { check(total) { charges.push(total); } }
    }, route === "stdin" ? bytes : undefined)).toEqual({
        exitCode: 0, stdout: Array.from({ length: 100 }, (_, i) => `${i} 1 1 100 ${i + 1} ${1 - i % 2} ${1 - i % 2} ${1 - i % 2};`).join(""), stderr: ""
    });
    expect(decode).toHaveBeenCalledOnce();
    expect(frames).toBe(100);
    const reads = await Promise.all(read.mock.results.map(result => result.value as Promise<Uint8Array>));
    expect(reads.reduce((size, bytes) => size + bytes.length, 0)).toBeLessThan(bytes.length * 4);
    expect(charges).toEqual([bytes.length]);
    expect(open).toHaveBeenCalledTimes(route === "file" ? 1 : 0);
    expect(release.mock.calls.length).toBe(open.mock.calls.length);
});

it.each([
    ["[-1]", [99]], ["[0-2]", [0, 1, 2]], ["[99-97]", [99, 98, 97]],
    ["[98-99]", [98, 99]], ["[99,0,99]", [99, 0, 99]]
] as const)("reuses APNG pixels in selected order %s", async (selector, frames) => {
    const bytes = animation(), fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/input.png", bytes);
    const decode = vi.spyOn(apng, "readApng");
    onTestFinished(() => decode.mockRestore());
    expect(await runIdentifyCli(["-format", "%s %n %T %[fx:mean.r];", `APNG:/input.png${selector}`], { filesystem: fs, cwd: "/" }))
        .toEqual({ exitCode: 0, stdout: frames.map(i => `${i} ${frames.length} ${i + 1} ${1 - i % 2};`).join(""), stderr: "" });
    expect(decode).toHaveBeenCalledOnce();
});

it("rejects corrupt final pixels even when only frame zero is requested", async () => {
    const bytes = animation(), last = bytes.lastIndexOf("fdAT");
    const data = bytes.subarray(last + 4, last + 4 + bytes.readUInt32BE(last - 4));
    data.fill(0, 4);
    bytes.set(makeChunk("fdAT", data), last - 4);
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/input.png", bytes);
    const open = vi.spyOn(fs, "open"), release = vi.spyOn(fs, "release");
    await withIdentifyFiles({ filesystem: fs, cwd: "/" }, undefined, new AbortController().signal, async read => {
        for (let attempt = 0; attempt < 2; attempt++) {
            expect(await read("APNG:/input.png", { page: 0 }, false, async (_metadata, _size, pixels) => {
                await pixels(); return "invalid success";
            })).toHaveProperty("error");
        }
    });
    expect(open).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledOnce();
});

it.each(["cancel", "revision", "input-budget"])("preserves %s checks with retained pixels", async fault => {
    const bytes = animation(), fs = createMemoryFuseFileSystem(), controller = new AbortController();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/input.png", bytes);
    const open = vi.spyOn(fs, "open"), release = vi.spyOn(fs, "release");
    const reason = new Error("stop pixel inspection");
    let output = false;
    const result = runIdentifyCli(["+ping", "APNG:/input.png"], {
        filesystem: fs, cwd: "/",
        inputBudget: { check(total) { if (fault === "input-budget" && total > bytes.length - 1) throw reason; } },
        stdout: { async write() {
            if (output) return;
            output = true;
            if (fault === "cancel") controller.abort(reason);
            if (fault === "revision") await writeFuseFile(fs, "/input.png", animation(2));
        } }
    }, undefined, controller.signal);
    if (fault === "revision") await expect(result).rejects.toMatchObject({ code: "EAGAIN" });
    else await expect(result).rejects.toBe(reason);
    expect(release.mock.calls.length).toBe(open.mock.calls.length);
});

it("retires decoded frames when switching inputs and between commands", async () => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/first.png", animation(2));
    await writeFuseFile(fs, "/second.png", animation(3));
    const decode = vi.spyOn(apng, "readApng");
    onTestFinished(() => decode.mockRestore());
    const args = ["-format", "%s %n %T %[fx:mean.r];", "APNG:/first.png[1]", "APNG:/second.png[2]", "APNG:/first.png[0]"];
    const expected = { exitCode: 0, stdout: "1 1 2 0;2 1 3 1;0 1 1 1;", stderr: "" };
    expect(await runIdentifyCli(args, { filesystem: fs, cwd: "/" })).toEqual(expected);
    expect(decode).toHaveBeenCalledTimes(3);
    expect(await runIdentifyCli(args, { filesystem: fs, cwd: "/" })).toEqual(expected);
    expect(decode).toHaveBeenCalledTimes(6);
});
