import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished, vi } from "vitest";
import { runIdentifyCli, runIdentifyCliSync } from "./index.js";

// Independent, uncompressed grayscale TIFFs with different dimensions and ICC bytes.
function tiff(count: number, big = false, little = true) {
    const countSize = big ? 8 : 2, entrySize = big ? 20 : 12, offsetSize = big ? 8 : 4;
    const header = big ? 16 : 8, stride = 2048, tags = 10;
    const bytes = new Uint8Array(header + count * stride), view = new DataView(bytes.buffer);
    const number = (at: number, size: number, value: number) => {
        if (size === 8) view.setBigUint64(at, BigInt(value), little);
        else if (size === 4) view.setUint32(at, value, little);
        else view.setUint16(at, value, little);
    };
    bytes.set(little ? [73, 73] : [77, 77]); number(2, 2, big ? 43 : 42);
    if (big) number(4, 2, 8);
    number(big ? 8 : 4, offsetSize, header);
    const links: number[] = [];
    for (let page = 0; page < count; page++) {
        const at = header + page * stride, width = 32 + page % 5, height = 24 + page % 7;
        const data = at + countSize + tags * entrySize + offsetSize;
        number(at, countSize, tags);
        const entries = [[256, 4, 1, width], [257, 4, 1, height], [258, 3, 1, 8], [259, 3, 1, 1], [262, 3, 1, 1],
            [273, 4, 1, data + 16], [277, 3, 1, 1], [278, 4, 1, height], [279, 4, 1, width * height], [34675, 7, 16, data]];
        entries.forEach(([tag, type, length, value], i) => {
            const p = at + countSize + i * entrySize;
            number(p, 2, tag!); number(p + 2, 2, type!); number(p + 4, offsetSize, length!);
            number(p + (big ? 12 : 8), type === 3 ? 2 : type === 7 ? offsetSize : 4, value!);
        });
        bytes.fill(page % 256, data, data + 16);
        const link = at + countSize + tags * entrySize;
        links.push(link);
        number(link, offsetSize, page + 1 === count ? 0 : at + stride);
    }
    return { bytes, links, number, header, offsetSize };
}

it.each([10, 100, 200])("scans %i TIFF frames with linear source reads and one input admission", async count => {
    const { bytes } = tiff(count), fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.tiff", bytes);
    const read = vi.spyOn(fs, "read"), open = vi.spyOn(fs, "open"), release = vi.spyOn(fs, "release");
    const charges: number[] = [];
    const args = ["-ping", "-format", "%s %w %h %n\\n", "/in.tiff"];
    const result = await runIdentifyCli(args, { filesystem: fs, cwd: "/", inputBudget: { check(total) { charges.push(total); } } });
    expect(result).toEqual({ exitCode: 0, stderr: "", stdout: Array.from({ length: count }, (_, i) => `${i} ${32 + i % 5} ${24 + i % 7} ${count}\n`).join("") });
    expect(read.mock.calls.reduce((sum, call) => sum + call[3], 0)).toBeLessThan(bytes.length * 8 + 8192);
    expect(read.mock.calls.length).toBeLessThanOrEqual(Math.ceil(bytes.length / 4096) * 8 + 8);
    expect(open).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledOnce();
    expect(charges).toEqual([bytes.length]);
    expect(await readFuseFile(fs, "/in.tiff")).toEqual(bytes);
});

for (const big of [false, true]) for (const little of [false, true]) {
    it(`preserves TIFF selectors and differing metadata (big=${big}, little=${little})`, async () => {
        const { bytes } = tiff(4, big, little), fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/in.tiff", bytes);
        for (const selector of ["", "[0]", "[3]", "[3,0,2,3]", "[3-1]"]) {
            const args = ["-ping", "-format", "%s %w %h %n %[profiles]\\n", "/in.tiff" + selector];
            const expected = runIdentifyCliSync(args, new Map([["/in.tiff", bytes]]));
            expect(expected.exitCode, expected.stderr).toBe(0);
            expect(await runIdentifyCli(args, { filesystem: fs, cwd: "/" })).toEqual(expected);
            expect(await runIdentifyCli([...args.slice(0, -1), "tiff:-" + selector], { filesystem: fs, cwd: "/" }, bytes)).toEqual(expected);
        }
    });
}

it.each(["truncated", "cyclic"])("rejects late %s TIFF directories even when selecting the first frame", async fault => {
    const input = tiff(20), fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    input.number(input.links.at(-1)!, input.offsetSize, fault === "cyclic" ? input.header : input.bytes.length - 1);
    await writeFuseFile(fs, "/in.tiff", input.bytes);
    const open = vi.spyOn(fs, "open"), release = vi.spyOn(fs, "release");
    for (const selector of ["", "[0]", "[19,0]"]) {
        const result = await runIdentifyCli(["-ping", "/in.tiff" + selector], { filesystem: fs, cwd: "/" });
        expect(result.exitCode).toBe(1);
        expect(result.stdout).toBe("");
        expect(result.stderr).toContain(fault === "cyclic" ? "Cyclic TIFF directory chain" : "Truncated TIFF directory");
    }
    expect(release.mock.calls.length).toBe(open.mock.calls.length);
    expect(await readFuseFile(fs, "/in.tiff")).toEqual(input.bytes);
});

it.each(["read", "output"])("closes the owned TIFF input when %s is cancelled", async phase => {
    const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel TIFF");
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.tiff", tiff(20).bytes);
    const original = fs.read.bind(fs), open = vi.spyOn(fs, "open"), release = vi.spyOn(fs, "release");
    if (phase === "read") vi.spyOn(fs, "read").mockImplementation(async (...args) => {
        const bytes = await original(...args);
        if (args[2] > 4096n) controller.abort(reason);
        return bytes;
    });
    await expect(runIdentifyCli(["-ping", "/in.tiff"], { filesystem: fs, cwd: "/", stdout: { async write() {
        if (phase === "output") controller.abort(reason);
    } } }, undefined, controller.signal)).rejects.toBe(reason);
    expect(open).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledOnce();
});

it("keeps the TIFF index scoped to its owned input and verifies revisions", async () => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    for (const count of [2, 3]) {
        await writeFuseFile(fs, "/in.tiff", tiff(count).bytes);
        const result = await runIdentifyCli(["-ping", "-format", "%n;", "/in.tiff"], { filesystem: fs, cwd: "/" });
        expect(result).toEqual({ exitCode: 0, stderr: "", stdout: `${count};`.repeat(count) });
    }
    let changed = false;
    await expect(runIdentifyCli(["-ping", "/in.tiff"], { filesystem: fs, cwd: "/", stdout: { async write() {
        if (!changed) { changed = true; await writeFuseFile(fs, "/in.tiff", tiff(4).bytes); }
    } } })).rejects.toMatchObject({ code: "EAGAIN" });
});
