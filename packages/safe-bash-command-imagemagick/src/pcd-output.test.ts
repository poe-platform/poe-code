import { encodeImage } from "@poe-code/image-ast/portable";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import { runConvertCli, runConvertCliSync } from "./index.js";

const input = encodeImage({ width: 17, height: 11, data: Uint8Array.from({ length: 17 * 11 * 4 }, (_, i) => [255, 0, 0, 255][i % 4]!), format: "png", space: "srgb", channels: 4, depth: "uchar", density: 72, hasAlpha: true }, { format: "png" }).data;

// ImageMagick 7.1.2-35 coders/pcd.c: PCD_IPI at sector 1, orientation
// at 0xe02, and three uncompressed YCC 4:2:0 levels at sectors 4, 23, 96.
function checkPcd(bytes: Uint8Array, portrait = false): void {
    expect(bytes.length).toBe(788480);
    expect([...bytes.subarray(0, 32)]).toEqual(Array(32).fill(255));
    expect(new TextDecoder().decode(bytes.subarray(2048, 2055))).toBe("PCD_IPI");
    expect(bytes[0xe02]).toBe(portrait ? 1 : 0);
    for (const [offset, width, height] of [[8192, 192, 128], [47104, 384, 256], [196608, 768, 512]]) {
        const end = offset! + width! * height! * 3 / 2;
        expect(bytes.subarray(end, end + 2048).every(byte => byte === 0)).toBe(true);
        // @imagemagick/magick-wasm 0.0.47 (7.1.2-37 Q8), #dfdfdf border.
        expect([...bytes.subarray(offset!, offset! + 8)]).toEqual(Array(8).fill(245));
        expect(bytes[offset! + 2 * width!]).toBe(156);
        expect(bytes[offset! + 2 * width! + width! / 2]).toBe(137);
        // Independently recorded center YCC values for the 17×11 red source;
        // one-byte tolerance covers Q8 vs Q16 rounding during chroma filtering.
        const center = offset! + Math.floor(height! / 4) * width! * 3;
        const expected = width === 192 ? [84, 113, 204] : width === 384 ? [83, 78, 252] : [84, 72, 255];
        for (const [i, position] of [center + width! / 2, center + width! * 2.25, center + width! * 2.75].entries()) {
            expect(Math.abs(bytes[position]! - expected[i]!)).toBeLessThanOrEqual(1);
        }
    }
}

for (const retained of [false, true]) for (const target of ["/sample.pcd", "pcd:/prefpcd", "/sample.pcds", "pcds:/prefpcds", "PCD:-"]) {
    it(`writes Photo CD for ${target}, retained=${retained}`, async () => {
        const files = new Map([["/chart.png", input]]), fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/chart.png", input);
        const result = await runConvertCli(["/chart.png", target], retained ? { filesystem: fs, cwd: "/" } : files);
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        const path = target.includes(":") ? target.slice(target.indexOf(":") + 1) : target;
        checkPcd(path === "-" ? result.stdoutBytes! : retained ? await readFuseFile(fs, path) : files.get(path)!);
        const paths = retained ? (await readFuseDirectory(fs, "/")).map(entry => "/" + new TextDecoder().decode(entry.name)) : [...files.keys()];
        expect(paths.sort()).toEqual(["/chart.png", ...(path === "-" ? [] : [path])].sort());
    });
}

it("writes portrait orientation through the synchronous SDK", () => {
    const result = runConvertCliSync(["-size", "11x17", "xc:red", "pcds:-"], new Map());
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    checkPcd(result.stdoutBytes!, true);
});

import { createCommandArguments } from "safe-bash-contracts/command";
import type { CommandContext } from "safe-bash-contracts/command";
import { bindFileOutputBudget } from "safe-bash-contracts/filesystem-output-budget";
import { registerYieldCheckpoint } from "safe-bash-contracts/yield";
import { createMagickCommand } from "./index.js";
import { encodePcdFromStorage } from "./pcd-output.js";

it.each(["memory", "output", "cpu", "cancel"])("preserves an existing Photo CD destination on %s refusal", async refusal => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const original = new TextEncoder().encode("original");
    await writeFuseFile(fs, "/out", original);
    await writeFuseFile(fs, "/chart.png", input);
    const controller = new AbortController(), failure = new Error(`${refusal} refused`);
    let live = 0, expanded = false, writing = false;
    const context: CommandContext = {
        command: "magick", args: createCommandArguments(["/chart.png", "pcds:/out"]).args,
        fs, cwd: "/", env: {}, signal: controller.signal, stdin: (async function* () {})(),
        stdout: { async write() {} }, stderr: { async write() {} }, registerCleanup() {},
        memoryBudget: { reserve(bytes) {
            if (bytes > 1024 * 1024) { expanded = true; if (refusal === "memory") throw failure; }
            live += bytes;
            return () => { live -= bytes; };
        } }
    };
    bindFileOutputBudget(context, sink => ({ async write(bytes) {
        writing = true;
        if (refusal === "output") throw failure;
        await sink.write(bytes);
    } }));
    registerYieldCheckpoint(controller.signal, () => {
        if (refusal === "cpu" && writing) throw failure;
        if (refusal === "cancel" && expanded) controller.abort(failure);
    });
    if (refusal === "output") expect(await createMagickCommand().execute(context)).toEqual({ exitCode: 1 });
    else await expect(createMagickCommand().execute(context)).rejects.toBe(failure);
    expect(await readFuseFile(fs, "/out")).toEqual(original);
    expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(["chart.png", "out"]);
    expect(expanded).toBe(true);
    expect(live).toBe(0);
});

it("cancels buffered encoding before publishing", async () => {
    const files = new Map([["/chart.png", input], ["/out", input]]);
    const controller = new AbortController(), failure = new Error("cancel Photo CD");
    registerYieldCheckpoint(controller.signal, () => { controller.abort(failure); });
    expect(await runConvertCli(["/chart.png", "pcd:/out"], files, undefined, controller.signal)).toMatchObject({ exitCode: 1, stderr: "magick: cancel Photo CD\n" });
    expect(files.get("/out")).toBe(input);
});

it("admits expansion before any source reads and releases it on cancellation", async () => {
    const controller = new AbortController(), failure = new Error("cancel source read");
    let live = 0, reads = 0;
    const storage = {
        memoryBudget: { reserve(bytes: number) { live += bytes; return () => { live -= bytes; }; } },
        allocate() { throw new Error("unexpected storage allocation"); }, async write() {},
        async read(_position: number, length: number) {
            expect(live).toBeGreaterThan(1024 * 1024);
            expect(length).toBeLessThanOrEqual(4096);
            reads++;
            controller.abort(failure);
            return new Uint8Array(length);
        }
    };
    const chunks = encodePcdFromStorage({ width: 17, height: 11, position: 0, hasAlpha: false } as Parameters<typeof encodePcdFromStorage>[0], storage, controller.signal);
    await expect(chunks.next()).rejects.toBe(failure);
    expect(reads).toBe(1);
    expect(live).toBe(0);
});

it.each([false, true])("preserves -write and single-image scene naming (retained=%s)", async retained => {
    const files = new Map([["/chart.png", input]]), fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/chart.png", input);
    const result = await runConvertCli(["/chart.png", "-write", "pcds:/written", "+clone", "/out.pcd"], retained ? { filesystem: fs, cwd: "/" } : files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    for (const path of ["/written", "/out-0.pcd", "/out-1.pcd"]) checkPcd(retained ? await readFuseFile(fs, path) : files.get(path)!);
});

it.each([false, true])("checks the expanded dimensions before output and preserves the destination (retained=%s)", async retained => {
    const files = new Map([["/out", input]]), fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/out", input);
    const result = await runConvertCli(["-limit", "width", "100", "xc:red", "pcd:/out"], retained ? { filesystem: fs, cwd: "/" } : files);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("width resource limit exceeded");
    expect(retained ? await readFuseFile(fs, "/out") : files.get("/out")).toEqual(input);
});

it("rotates portrait pixels clockwise and records the inverse display orientation", () => {
    // Source left half red, right half blue; its stored landscape is red above blue.
    const pixels = Uint8Array.from({ length: 4 * 6 * 3 }, (_, i) => (Math.floor(i / 3) % 4 < 2 ? [255, 0, 0] : [0, 0, 255])[i % 3]!);
    const ppm = Buffer.concat([Buffer.from("P6\n4 6\n255\n"), pixels]);
    const result = runConvertCliSync(["/in.ppm", "pcd:-"], new Map([["/in.ppm", ppm]]));
    expect(result.exitCode).toBe(0);
    const bytes = result.stdoutBytes!;
    expect(bytes[0xe02]).toBe(1);
    const luma = (x: number, y: number) => bytes[196608 + Math.floor(y / 2) * 768 * 3 + y % 2 * 768 + x];
    expect(luma(383, 254)).toBe(84);
    expect(luma(383, 257)).toBe(32);
});
