import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, type CommandContext } from "safe-bash-contracts/command";
import { bindFileOutputBudget } from "safe-bash-contracts/filesystem-output-budget";
import { decodeImage } from "@poe-code/image-ast/portable";
import { expect, it, onTestFinished, vi } from "vitest";
import controls from "./fixtures/dds-mipmaps.json" with { type: "json" };
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

it.each(["sync", "map", "filesystem"] as const)("writes explicit DDS mip counts and independently recorded reduced pixels (%s)", async mode => {
    for (const control of controls.cases) for (const count of [0, 2, 4]) {
        const input = Buffer.from(control.input, "hex"), files = new Map([["/in.pam", input as Uint8Array]]);
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/in.pam", input);
        const args = ["/in.pam", "-define", `dds:mipmaps=${count}`, "dds:/out.raw"];
        const result = mode === "sync" ? runMagickCliSync(args, files) : await runMagickCli(args, mode === "map" ? files : { filesystem: fs, cwd: "/" });
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        const bytes = Buffer.from(mode === "filesystem" ? await readFuseFile(fs, "/out.raw") : files.get("/out.raw")!);
        expect(bytes.readUInt32LE(28)).toBe(count + 1);
        expect(bytes.readUInt32LE(8) & 0x20000).toBe(count ? 0x20000 : 0);
        expect(bytes.readUInt32LE(108)).toBe(count ? 0x401008 : 0x1000);
        expect(bytes.readUInt32LE(88)).toBe(32); // Preserve the uncompressed default.
        const expected = Buffer.concat(control.levels.slice(0, count).map(hex => Buffer.from(hex, "hex")));
        expect(bytes.subarray(128 + 16 * 16 * 4)).toEqual(expected);
        expect(bytes.length).toBe(128 + 16 * 16 * 4 + expected.length);
    }
});

it.each([false, true])("snapshots mip settings at -write and clears them with +define (stored=%s)", async stored => {
    const fs = createMemoryFuseFileSystem(), files = new Map<string, Uint8Array>();
    onTestFinished(() => fs.destroy());
    const args = ["-size", "16x16", "xc:red", "xc:blue", "-define", "dds:mipmaps=2", "-write", "dds:/mips", "+define", "dds:mipmaps", "dds:/base"];
    const result = stored ? await runMagickCli(args, { filesystem: fs, cwd: "/" }) : runMagickCliSync(args, files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    for (const [path, count, length] of [["/mips", 3, 1472], ["/base", 0, 1152]] as const) {
        const bytes = Buffer.from(stored ? await readFuseFile(fs, path) : files.get(path)!);
        expect(bytes.readUInt32LE(28)).toBe(count);
        expect(bytes.length).toBe(length);
        for (let offset = 128; offset < bytes.length; offset += 4) expect([...bytes.subarray(offset, offset + 4)]).toEqual([255, 0, 0, 255]);
    }
});

it.each([false, true])("bounds excessive mip counts and handles rectangular and non-power-of-two images (stored=%s)", async stored => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    for (const [size, count, pixels] of [["8x2", 4, 16 + 4 + 2 + 1], ["1x1", 1, 1], ["7x4", 1, 28]] as const) {
        const args = ["-size", size, "xc:red", "-define", "dds:mipmaps=9007199254740991", "dds:-"];
        const result = stored ? await runMagickCli(args, { filesystem: fs, cwd: "/" }) : runMagickCliSync(args, new Map());
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        const bytes = Buffer.from(result.stdoutBytes!);
        expect(bytes.readUInt32LE(28)).toBe(count);
        expect(bytes.length).toBe(128 + pixels * 4);
    }
});

it.each([false, true])("rejects invalid mip counts without replacing output (stored=%s)", async stored => {
    const fs = createMemoryFuseFileSystem(), original = Uint8Array.of(1, 2, 3);
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/out.dds", original);
    const files = new Map([["/out.dds", original]]);
    for (const count of ["-1", "1.5", "Infinity", "fromlist", ""]) {
        const args = ["xc:red", "-define", `dds:mipmaps=${count}`, "/out.dds"];
        const result = stored ? await runMagickCli(args, { filesystem: fs, cwd: "/" }) : runMagickCliSync(args, files);
        expect(result.exitCode).toBe(1);
        expect(result.stderr).toContain("dds:mipmaps");
        expect(stored ? await readFuseFile(fs, "/out.dds") : files.get("/out.dds")).toEqual(original);
    }
});

it("charges buffered mip surfaces against the pixel cache limit", () => {
    const args = ["-limit", "memory", "9000", "-size", "16x16", "xc:red"];
    expect(runMagickCliSync([...args, "dds:-"], new Map()).exitCode).toBe(0);
    const files = new Map<string, Uint8Array>();
    const result = runMagickCliSync([...args, "-define", "dds:mipmaps=2", "/out.dds"], files);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("memory resource limit");
    expect(files.size).toBe(0);
});

it("accounts for mip work, memory and published bytes, unwinding failures without partial output", async () => {
    const input = Buffer.from(controls.cases[2]!.input, "hex"), original = Uint8Array.of(1, 2, 3);
    async function invocation() {
        const fs = createMemoryFuseFileSystem(), controller = new AbortController();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/in.pam", input);
        await writeFuseFile(fs, "/out.dds", original);
        const cleanups: (() => void | Promise<void>)[] = [];
        onTestFinished(async () => { for (const cleanup of cleanups) await cleanup(); });
        const context: CommandContext = {
            command: "magick", args: createCommandArguments(["/in.pam", "-define", "dds:mipmaps=4", "/out.dds"]).args,
            fs, cwd: "/", env: {}, signal: controller.signal, stdin: (async function* () {})(),
            stdout: { write: vi.fn(async () => {}) }, stderr: { write: vi.fn(async () => {}) },
            registerCleanup(cleanup) { cleanups.push(cleanup); },
        };
        return { context, controller };
    }
    const baseline = await invocation();
    let checks = 0, beforePublication = 0, reservations = 0, live = 0, peak = 0, outputBytes = 0;
    const publish = baseline.context.fs.publish!.bind(baseline.context.fs);
    vi.spyOn(baseline.context.fs, "publish").mockImplementation((parent, name, source, options) => publish(parent, name, (async function* () {
        yield* source;
        beforePublication = checks;
    })(), options));
    bindFileOutputBudget(baseline.context, sink => ({ async write(bytes) { outputBytes += bytes.length; await sink.write(bytes); } }));
    const inputCheck = vi.fn();
    expect(await createMagickCommand().execute({ ...baseline.context,
        checkBudget() { checks++; }, inputBudget: { maxBytes: input.length, check: inputCheck },
        memoryBudget: { reserve(bytes) { reservations++; live += bytes; peak = Math.max(peak, live); return () => { live -= bytes; }; } },
    })).toEqual({ exitCode: 0 });
    expect(live).toBe(0);
    expect(peak).toBeGreaterThan(0);
    expect(peak).toBeLessThan(2 * 1024 * 1024);
    expect(beforePublication).toBeGreaterThan(20);
    expect(inputCheck.mock.calls.at(-1)![0]).toBe(input.length);
    expect(outputBytes).toBe(128 + (256 + 64 + 16 + 4 + 1) * 4);
    expect((await readFuseFile(baseline.context.fs, "/out.dds")).length).toBe(outputBytes);
    for (const failure of ["work", "memory", "cancel", "bytes"] as const) {
        const run = await invocation(), reason = new Error(`DDS ${failure} refused`);
        let work = 0, allocations = 0, retained = 0;
        if (failure === "bytes") bindFileOutputBudget(run.context, () => ({ async write() { throw reason; } }));
        const result = createMagickCommand().execute({ ...run.context,
            checkBudget() { if (++work === Math.floor(beforePublication / 2)) {
                if (failure === "work") throw reason;
                if (failure === "cancel") run.controller.abort(reason);
            } },
            memoryBudget: { reserve(bytes) {
                if (++allocations === Math.floor(reservations / 2) && failure === "memory") throw reason;
                retained += bytes; return () => { retained -= bytes; };
            } },
        });
        if (failure === "bytes") expect(await result).toEqual({ exitCode: 1 });
        else await expect(result).rejects.toBe(reason);
        expect(retained).toBe(0);
        expect(await readFuseFile(run.context.fs, "/out.dds")).toEqual(original);
        expect(Buffer.from(await readFuseFile(run.context.fs, "/in.pam"))).toEqual(input);
        expect(run.context.stdout.write).not.toHaveBeenCalled();
    }
});

it.each([false, true])("encodes every mip with the selected DXT compression (stored=%s)", async stored => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    for (const compression of ["dxt1", "dxt5"]) {
        const args = ["-size", "16x16", "xc:#163d8d80", "-define", `dds:compression=${compression}`, "-define", "dds:mipmaps=4", "dds:-"];
        const result = stored ? await runMagickCli(args, { filesystem: fs, cwd: "/" }) : runMagickCliSync(args, new Map());
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        const bytes = Buffer.from(result.stdoutBytes!), blockBytes = compression === "dxt1" ? 8 : 16;
        expect(bytes.readUInt32LE(28)).toBe(5);
        expect(bytes.subarray(84, 88).toString()).toBe(compression.toUpperCase());
        let offset = 128;
        for (const size of [16, 8, 4, 2, 1]) {
            const length = Math.ceil(size / 4) ** 2 * blockBytes;
            const level = Buffer.concat([bytes.subarray(0, 128), bytes.subarray(offset, offset + length)]);
            level.writeUInt32LE(size, 12); level.writeUInt32LE(size, 16);
            level.writeUInt32LE(length, 20); level.writeUInt32LE(1, 28);
            const decoded = decodeImage(level).data;
            expect(decoded.length).toBe(size * size * 4);
            const expected = [22, 61, 141, compression === "dxt1" ? 255 : 128];
            decoded.forEach((value, index) => expect(Math.abs(value - expected[index % 4]!)).toBeLessThanOrEqual(index % 4 === 3 ? 0 : 8));
            offset += length;
        }
        expect(offset).toBe(bytes.length);
    }
});
