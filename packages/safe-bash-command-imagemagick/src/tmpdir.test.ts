import { decodeImage, encodeImage } from "@poe-code/image-ast";
import { expect, it, onTestFinished, vi } from "vitest";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createMountFuseFileSystem } from "@poe-code/safe-fs/fs/mount";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createCompareCommand, createIdentifyCommand, createMagickCommand, runIdentifyCli, runConvertCliSync } from "./index.js";
import { withImageInputs } from "./image-input.js";
import { withCompareFiles } from "./compare-file.js";

// Keep real spill I/O and owner cleanup, with one resident page so image tests stay small.
vi.mock("@poe-code/safe-fs/storage", async importOriginal => {
    const actual = await importOriginal<typeof import("@poe-code/safe-fs/storage")>();
    return { ...actual,
        PagedStorage: class extends actual.PagedStorage {
            constructor(context: ConstructorParameters<typeof actual.PagedStorage>[0], maxPages?: number, cache?: InstanceType<typeof actual.PagedStorageCache>) {
                super(context, maxPages ?? 1, cache);
            }
        },
        PagedStorageCache: class extends actual.PagedStorageCache {
            constructor(capacity?: number, pageBytes?: number) { super(capacity ?? 1, pageBytes); }
        }
    };
});

const image = encodeImage(decodeImage(undefined, { create: { width: 129, height: 129, channels: 4, background: "red" } }), { format: "png" }).data;

async function mountedInput(bytes = image) {
    const root = createMemoryFuseFileSystem(), scratch = createMemoryFuseFileSystem();
    await writeFuseFile(root, "/input.png", bytes);
    const fs = createMountFuseFileSystem([
        { path: "/", core: root, readOnly: true },
        { path: "/scratch", core: scratch, readOnly: false }
    ]);
    onTestFinished(async () => { await fs.destroy(); await root.destroy(); await scratch.destroy(); });
    const rootOpened = vi.spyOn(root, "createAnonymous");
    const opened = vi.spyOn(scratch, "createAnonymous"), released = vi.spyOn(scratch, "release");
    const attempts = vi.spyOn(fs, "createAnonymous");
    return { fs, root, scratch, opened, async retired() {
        expect(rootOpened).not.toHaveBeenCalled();
        expect(attempts.mock.calls.length).toBe(opened.mock.calls.length);
        expect(opened.mock.calls.length).toBeGreaterThan(0);
        for (const result of opened.mock.results) {
            const entry = await result.value;
            expect(released.mock.calls.filter(call => call[1] === entry.fh)).toHaveLength(1);
        }
        expect(await readFuseFile(root, "/input.png", { maxBytes: bytes.length })).toEqual(bytes);
    } };
}

for (const operation of ["identify", "resize", "compare"] as const) {
    it(`uses TMPDIR for ${operation} with identical command output and a read-only cwd`, async () => {
        const fixture = await mountedInput();
        const command = operation === "identify" ? createIdentifyCommand() : operation === "compare" ? createCompareCommand() : createMagickCommand();
        const argv = operation === "identify" ? ["-verbose", "/input.png"]
            : operation === "compare" ? ["-metric", "RMSE", "/input.png", "/input.png", "/scratch/output.png"]
            : ["/input.png", "-resize", "32x32", "/scratch/output.png"];
        const args = createCommandArguments(argv);
        const results = [];
        for (const [cwd, env] of [["/scratch", {}], ["/", { TMPDIR: "/scratch" }]] as const) {
            let stdout = "", stderr = "";
            const result = await command.execute({ command: command.name, args: args.args, argumentValues: args,
                cwd, env, fs: fixture.fs, signal: new AbortController().signal, stdin: (async function* () {})(),
                stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
                stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
            expect(result.exitCode, stderr).toBe(0);
            results.push({ ...result, stdout, stderr, output: operation === "identify" ? undefined : await readFuseFile(fixture.fs, "/scratch/output.png") });
            await fixture.retired();
        }
        expect(results[1]).toEqual(results[0]);
        expect((await readFuseDirectory(fixture.scratch, "/")).map(entry => new TextDecoder().decode(entry.name))).toEqual(operation === "identify" ? [] : ["output.png"]);
    });
}

for (const magick of [false, true]) {
    it(`checks the ${magick ? "magick compare" : "compare"} owner after scratch cleanup before reporting AE`, async () => {
        const fixture = await mountedInput();
        const command = magick ? createMagickCommand() : createCompareCommand();
        const args = createCommandArguments([...(magick ? ["compare"] : []), "-metric", "AE", "/input.png", "/input.png", "null:"]);
        const reason = new Error("execution budget exhausted during scratch cleanup");
        const stdout = vi.fn(async () => {}), stderr = vi.fn(async () => {});
        await expect(command.execute({ command: command.name, args: args.args, argumentValues: args,
            cwd: "/", env: { TMPDIR: "/scratch" }, fs: fixture.fs, signal: new AbortController().signal,
            stdin: (async function* () {})(), stdout: { write: stdout }, stderr: { write: stderr },
            checkBudget() { if (vi.mocked(fixture.scratch.release).mock.calls.length) throw reason; }
        })).rejects.toBe(reason);
        expect(stdout).not.toHaveBeenCalled();
        expect(stderr).not.toHaveBeenCalled();
        await fixture.retired();
        expect(await readFuseDirectory(fixture.scratch, "/")).toEqual([]);
    });
}

it("passes the SDK environment to verbose identify storage and preserves the cwd default", async () => {
    const fixture = await mountedInput();
    const expected = await runIdentifyCli(["-verbose", "/input.png"], { filesystem: fixture.fs, cwd: "/scratch" });
    expect(expected.exitCode).toBe(0);
    expect(await runIdentifyCli(["-verbose", "/input.png"], { filesystem: fixture.fs, cwd: "/", env: { TMPDIR: "/scratch" } })).toEqual(expected);
    await fixture.retired();
    expect(await readFuseDirectory(fixture.scratch, "/")).toEqual([]);
});

for (const source of ["stdin", "nonseekable"] as const) {
    for (const outcome of ["success", "failure", "cancellation"] as const) {
        it(`retires spilled ${source} input in TMPDIR after ${outcome}`, async () => {
            const bytes = new Uint8Array(3 * 65536).fill(37), fixture = await mountedInput(bytes);
            if (source === "nonseekable") vi.spyOn(fixture.root, "fileInfo").mockResolvedValue({ seekable: false });
            const controller = new AbortController(), reason = new Error(outcome);
            let charged = 0, finished = false;
            const stdin = (async function* () {
                try { for (let offset = 0; offset < bytes.length; offset += 16384) yield bytes.subarray(offset, offset + 16384); }
                finally { finished = true; }
            })();
            const result = withImageInputs({ filesystem: fixture.fs, cwd: "/", env: { TMPDIR: "/scratch" }, stdin,
                inputBudget: { check(total) { charged = total; } } }, undefined, controller.signal, async read => {
                return read(source === "stdin" ? "-" : "/input.png", async image => {
                    expect(fixture.opened).toHaveBeenCalledTimes(1);
                    expect(image.size).toBe(bytes.length);
                    expect(await image.read(0, 32)).toEqual(bytes.subarray(0, 32));
                    expect(await image.read(bytes.length - 32, 32)).toEqual(bytes.subarray(-32));
                    if (outcome === "cancellation") controller.abort(reason);
                    controller.signal.throwIfAborted();
                    if (outcome === "failure") throw reason;
                    return image.size;
                });
            });
            if (outcome === "success") expect(await result).toBe(bytes.length);
            else await expect(result).rejects.toBe(reason);
            expect(charged).toBe(bytes.length);
            if (source === "stdin") expect(finished).toBe(true);
            await fixture.retired();
            expect(await readFuseDirectory(fixture.scratch, "/")).toEqual([]);
        });
    }
}

for (const outcome of ["success", "failure", "cancellation"] as const) {
    it(`retires shared SDK pixel scratch in TMPDIR after ${outcome}`, async () => {
        const fixture = await mountedInput(), controller = new AbortController(), reason = new Error(outcome);
        const result = withCompareFiles({ filesystem: fixture.fs, cwd: "/", env: { TMPDIR: "/scratch" } }, undefined, controller.signal, async ({ storage }) => {
            const position = await storage.append(new Uint8Array(3 * 65536).fill(42));
            expect(fixture.opened).toHaveBeenCalledTimes(1);
            expect(await storage.read(position, 1)).toEqual(new Uint8Array([42]));
            if (outcome === "cancellation") {
                controller.abort(reason);
                await storage.read(position, 1);
            }
            if (outcome === "failure") throw reason;
        });
        if (outcome === "success") await result;
        else await expect(result).rejects.toBe(reason);
        await fixture.retired();
        expect(await readFuseDirectory(fixture.scratch, "/")).toEqual([]);
    });
}

it.each(["success", "write-error", "cancel"])("cleans up retained APNG pixels after scratch %s", async fault => {
    const files = new Map<string, Uint8Array>();
    expect(runConvertCliSync(["-size", "65x65", "xc:red", "xc:blue", "input.apng"], files).exitCode).toBe(0);
    const fixture = await mountedInput(files.get("input.apng")!);
    const controller = new AbortController(), reason = new Error("APNG scratch stopped");
    const write = fixture.scratch.write!.bind(fixture.scratch);
    if (fault !== "success") vi.spyOn(fixture.scratch, "write").mockImplementation(async (...args) => {
        if (fault === "write-error") throw reason;
        const count = await write(...args);
        controller.abort(reason);
        return count;
    });
    const result = runIdentifyCli(["-format", "%s %[fx:mean.r] %[fx:mean.b];", "APNG:/input.png[1,0,1]"], {
        filesystem: fixture.fs, cwd: "/", env: { TMPDIR: "/scratch" }
    }, undefined, controller.signal);
    if (fault === "cancel") await expect(result).rejects.toBe(reason);
    else if (fault === "write-error") expect(await result).toMatchObject({ exitCode: 1, stdout: "", stderr: expect.stringContaining(reason.message) });
    else expect(await result).toEqual({ exitCode: 0, stdout: "1 0 1;0 1 0;1 0 1;", stderr: "" });
    await fixture.retired();
    expect(await readFuseDirectory(fixture.scratch, "/")).toEqual([]);
});
