import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile, readFuseDirectory, symlinkFusePath, statFusePath } from "@poe-code/safe-fs/core";
import type { RgbaImage } from "@poe-code/image-ast/portable";
import { bindFileOutputBudget } from "safe-bash-contracts/filesystem-output-budget";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { withCompareFiles } from "./compare-file.js";
import * as output from "./raw-output.js";
import { runMagickCli } from "./index.js";

const original = Uint8Array.of(9);
const pixel: RgbaImage = { width: 1, height: 1, channels: 4, format: "raw", space: "srgb", depth: "uchar", density: 72, hasAlpha: true, data: Uint8Array.of(255, 0, 0, 255) };
afterEach(() => vi.restoreAllMocks());

it.each([false, true])("rejects fallback chunks before draining the encoder, symlink=%s", async symlink => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/out.svg", original);
    if (symlink) await symlinkFusePath(fs, "/out.svg", "/link.svg");
    const events: string[] = [], reason = new Error("output allowance exceeded");
    vi.spyOn(output, "encodeStoredImage").mockImplementation(async function* (): AsyncGenerator<Uint8Array, undefined> {
        try { for (let index = 0; index < 3; index++) { events.push(`encode:${index}`); yield Uint8Array.of(1, 2); } }
        finally { events.push("closed"); }
        return undefined;
    });
    const input = { filesystem: fs, cwd: "/", registerCleanup() {} };
    let remaining = 2;
    bindFileOutputBudget(input, sink => ({ async write(chunk) {
        events.push(`admit:${chunk.length}`);
        if (chunk.length > remaining) throw reason;
        remaining -= chunk.length;
        await sink.write(chunk);
    } }));
    await expect(withCompareFiles(input, undefined, new AbortController().signal, async session => {
        await session.publish(await session.retain(pixel), symlink ? "/link.svg" : "/out.svg", { format: "svg" });
    })).rejects.toBe(reason);
    expect(events).toEqual(["encode:0", "admit:2", "encode:1", "admit:2", "closed"]);
    expect(await readFuseFile(fs, "/out.svg")).toEqual(original);
    if (symlink) expect((await statFusePath(fs, "/link.svg", { followFinal: false })).type).toBe("symlink");
    expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(symlink ? ["link.svg", "out.svg"] : ["out.svg"]);
});

it.each([false, true])("awaits fallback publication without retaining queued chunks, cancel=%s", async cancel => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/out.svg", original);
    const controller = new AbortController(), reason = new Error("cancel fallback");
    let pulled = 0, consumed = 0, outstanding = 0, peak = 0, closed = false;
    vi.spyOn(output, "encodeStoredImage").mockImplementation(async function* (): AsyncGenerator<Uint8Array, undefined> {
        try { for (let index = 0; index < 8; index++) { pulled++; outstanding += 2; peak = Math.max(peak, outstanding); yield Uint8Array.of(index, index); } }
        finally { closed = true; }
        return undefined;
    });
    let started!: () => void, release!: () => void;
    const first = new Promise<void>(resolve => { started = resolve; }), gate = new Promise<void>(resolve => { release = resolve; });
    const publish = fs.publish!.bind(fs);
    vi.spyOn(fs, "publish").mockImplementation((parent, name, source, options) => publish(parent, name, (async function* () {
        for await (const chunk of source) {
            if (!consumed) { started(); await gate; }
            controller.signal.throwIfAborted();
            consumed++; outstanding -= chunk.length;
            yield chunk;
        }
    })(), options));
    const run = withCompareFiles({ filesystem: fs, cwd: "/" }, undefined, controller.signal, async session => {
        await session.publish(await session.retain(pixel), "/out.svg", { format: "svg" });
    });
    await Promise.race([first, run.then(() => { throw new Error("Output was not streamed"); })]);
    try { expect(pulled).toBe(1); expect(closed).toBe(false); if (cancel) controller.abort(reason); }
    finally { release(); }
    if (cancel) { await expect(run).rejects.toBe(reason); expect(pulled).toBe(1); expect(await readFuseFile(fs, "/out.svg")).toEqual(original); }
    else { await run; expect(await readFuseFile(fs, "/out.svg")).toEqual(Uint8Array.from({ length: 16 }, (_, index) => Math.floor(index / 2))); expect(outstanding).toBe(0); }
    expect(peak).toBe(2);
    expect(closed).toBe(true);
    expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name))).toEqual(["out.svg"]);
});

it.each([false, true])("streams real retained SVG with cleanup, cancel=%s", async cancel => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/out.svg", original);
    const controller = new AbortController(), reason = new Error("cancel SVG");
    let chunks = 0, queued = 0, peak = 0;
    let started!: () => void, release!: () => void;
    const first = new Promise<void>(resolve => { started = resolve; }), gate = new Promise<void>(resolve => { release = resolve; });
    const publish = fs.publish!.bind(fs);
    vi.spyOn(fs, "publish").mockImplementation((parent, name, source, options) => publish(parent, name, (async function* () {
        for await (const chunk of source) {
            chunks++; queued += chunk.length; peak = Math.max(peak, queued);
            if (chunks === 1) { started(); await gate; }
            controller.signal.throwIfAborted();
            yield chunk;
            queued -= chunk.length;
        }
    })(), options));
    const args = ["-size", "2x2", "xc:red", "out.svg"];
    const run = runMagickCli(args, { filesystem: fs, cwd: "/" }, undefined, controller.signal);
    await Promise.race([first, run.then(() => { throw new Error("SVG was not streamed"); })]);
    try { expect(chunks).toBe(1); if (cancel) controller.abort(reason); }
    finally { release(); }
    if (cancel) { await expect(run).rejects.toBe(reason); expect(chunks).toBe(1); expect(await readFuseFile(fs, "/out.svg")).toEqual(original); }
    else {
        expect(await run).toEqual({ exitCode: 0, stdout: "", stderr: "" });
        const files = new Map<string, Uint8Array>();
        expect((await runMagickCli(args, files)).exitCode).toBe(0);
        expect(await readFuseFile(fs, "/out.svg")).toEqual(files.get("out.svg"));
        expect(chunks).toBeGreaterThan(1);
        expect(peak).toBeLessThan(files.get("out.svg")!.length);
        expect(queued).toBe(0);
    }
    expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name))).toEqual(["out.svg"]);
});

it("charges fallback output once and preserves an earlier publication on later rejection", async () => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/out.svg", original);
    const input = { filesystem: fs, cwd: "/", registerCleanup() {} }, reason = new Error("output allowance exceeded");
    const expected = new Map<string, Uint8Array>();
    await runMagickCli(["-size", "1x1", "xc:red", "first.svg"], expected);
    let remaining = expected.get("first.svg")!.length;
    bindFileOutputBudget(input, sink => ({ async write(chunk) {
        if (chunk.length > remaining) throw reason;
        remaining -= chunk.length;
        await sink.write(chunk);
    } }));
    await expect(withCompareFiles(input, undefined, new AbortController().signal, async session => {
        const image = await session.retain(pixel);
        await session.stage(image, "first.svg", { format: "svg" });
        await session.stage(image, "out.svg", { format: "svg" });
        await session.publishPending();
    })).rejects.toBe(reason);
    expect(remaining).toBe(0);
    expect(await readFuseFile(fs, "/first.svg")).toEqual(expected.get("first.svg"));
    expect(await readFuseFile(fs, "/out.svg")).toEqual(original);
    expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(["first.svg", "out.svg"]);
});
