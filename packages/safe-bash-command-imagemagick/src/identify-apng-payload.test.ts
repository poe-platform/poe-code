import { deflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished, vi } from "vitest";
import { makeChunk, PNG_SIGNATURE } from "../tests/png-chunk.js";
import { runIdentifyCli } from "./index.js";

// Two valid 128x128 RGBA frames with stored DEFLATE blocks, each larger than
// the retained input window. No disk fixture or native image tool is needed.
function animation() {
    const header = Buffer.alloc(13);
    header.writeUInt32BE(128); header.writeUInt32BE(128, 4); header[8] = 8; header[9] = 6;
    const control = Buffer.alloc(8); control.writeUInt32BE(2);
    const chunks: Uint8Array[] = [PNG_SIGNATURE, makeChunk("IHDR", header), makeChunk("acTL", control)];
    for (let index = 0; index < 2; index++) {
        const frame = Buffer.alloc(26);
        frame.writeUInt32BE(index); frame.writeUInt32BE(128, 4); frame.writeUInt32BE(128, 8);
        chunks.push(makeChunk("fcTL", frame));
        const pixels = deflateSync(Buffer.alloc(128 * (128 * 4 + 1)), { level: 0 });
        chunks.push(makeChunk(index ? "fdAT" : "IDAT", index ? Buffer.concat([Buffer.from([0, 0, 0, 2]), pixels]) : pixels));
    }
    chunks.push(makeChunk("IEND", new Uint8Array()));
    return Buffer.concat(chunks);
}

it.each(["", "[0]"])("skips large IDAT and fdAT payloads for metadata identify %s", async selector => {
    const bytes = animation(), fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/input.png", bytes);
    const read = vi.spyOn(fs, "read"), open = vi.spyOn(fs, "open"), release = vi.spyOn(fs, "release");
    const write = vi.spyOn(fs, "write").mockRejectedValue(new Error("unexpected pixel storage"));
    const charges: number[] = [];
    expect(await runIdentifyCli(["-ping", "-format", "%s %w %h %n;", `APNG:/input.png${selector}`], {
        filesystem: fs, cwd: "/", inputBudget: { check(total) { charges.push(total); } }
    })).toEqual({ exitCode: 0, stdout: selector ? "0 128 128 1;" : "0 128 128 2;1 128 128 2;", stderr: "" });
    const reads = await Promise.all(read.mock.results.map(result => result.value as Promise<Uint8Array>));
    expect(reads.reduce((size, bytes) => size + bytes.length, 0)).toBeLessThan(32768);
    expect(read.mock.calls.length).toBeLessThan(12);
    expect(charges.at(-1)).toBe(bytes.length);
    expect(write).not.toHaveBeenCalled();
    expect(open).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledOnce();
});

it.each([
    ["late-sequence", "Invalid APNG sequence"],
    ["late-bounds", "Invalid APNG frame bounds or operation"],
    ["truncated-IDAT", "Truncated APNG chunk"],
    ["truncated-fdAT", "Truncated APNG chunk"],
    ["missing-end", "Missing APNG end chunk"]
])("rejects %s beyond skipped payloads when selecting frame zero", async (fault, diagnostic) => {
    let bytes = animation();
    if (fault === "late-sequence") bytes.writeUInt32BE(99, bytes.indexOf("fdAT") + 4);
    if (fault === "late-bounds") bytes.writeUInt32BE(129, bytes.indexOf("fcTL", bytes.indexOf("fcTL") + 4) + 8);
    if (fault === "truncated-IDAT") bytes = bytes.subarray(0, bytes.indexOf("IDAT") + 32);
    if (fault === "truncated-fdAT") bytes = bytes.subarray(0, -20);
    if (fault === "missing-end") bytes = bytes.subarray(0, -12);
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/input.png", bytes);
    const open = vi.spyOn(fs, "open"), release = vi.spyOn(fs, "release");
    const result = await runIdentifyCli(["-ping", "-format", "%s %w %h %n", "APNG:/input.png[0]"], { filesystem: fs, cwd: "/" });
    expect(result).toMatchObject({ exitCode: 1, stdout: "" });
    expect(result.stderr).toContain(diagnostic);
    expect(open).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledOnce();
});

it.each(["short", "read-error", "cancel", "overread"])("preserves %s handling after skipping a payload", async fault => {
    const bytes = animation(), fs = createMemoryFuseFileSystem(), controller = new AbortController();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/input.png", bytes);
    const open = vi.spyOn(fs, "open"), release = vi.spyOn(fs, "release"), read = fs.read.bind(fs);
    const reason = new Error("stop after payload"), lateFrame = bytes.indexOf("fcTL", bytes.indexOf("fcTL") + 4) - 4;
    let reachedLateFrame = false;
    vi.spyOn(fs, "read").mockImplementation(async (ino, handle, position, length, options) => {
        if (position >= BigInt(lateFrame)) {
            reachedLateFrame = true;
            if (fault === "read-error") throw reason;
            if (fault === "cancel") controller.abort(reason);
            if (fault === "overread") return new Uint8Array(length + 1);
        }
        return read(ino, handle, position, fault === "short" ? Math.min(length, 7) : length, options);
    });
    const result = runIdentifyCli(["-ping", "-format", "%s %w %h %n;", "APNG:/input.png[0]"], { filesystem: fs, cwd: "/" }, undefined, controller.signal);
    if (fault === "short") expect(await result).toEqual({ exitCode: 0, stdout: "0 128 128 1;", stderr: "" });
    else if (fault === "cancel") await expect(result).rejects.toBe(reason);
    else {
        const failure = await result;
        expect(failure).toMatchObject({ exitCode: 1, stdout: "" });
        expect(failure.stderr).toContain(fault === "overread" ? "EIO" : reason.message);
    }
    expect(reachedLateFrame).toBe(true);
    expect(open).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledOnce();
});

it.each([0, -1])("charges skipped payloads against the complete input budget (%s)", async adjustment => {
    const bytes = animation(), fs = createMemoryFuseFileSystem(), reason = new Error("input budget exceeded");
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/input.png", bytes);
    const open = vi.spyOn(fs, "open"), release = vi.spyOn(fs, "release");
    const result = runIdentifyCli(["-ping", "-format", "%s %w %h %n;", "APNG:/input.png[0]"], {
        filesystem: fs, cwd: "/", inputBudget: { check(total) { if (total > bytes.length + adjustment) throw reason; } }
    });
    if (adjustment) await expect(result).rejects.toBe(reason);
    else expect(await result).toEqual({ exitCode: 0, stdout: "0 128 128 1;", stderr: "" });
    expect(open).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledOnce();
});
