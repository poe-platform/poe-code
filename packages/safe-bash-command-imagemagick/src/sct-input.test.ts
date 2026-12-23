import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, type CommandContext } from "safe-bash-contracts/command";
import { bindFileOutputBudget } from "safe-bash-contracts/filesystem-output-budget";
import { expect, it, onTestFinished, vi } from "vitest";
import { createConvertCommand, runConvertCli, runConvertCliSync, runIdentifyCli, runIdentifyCliSync } from "./index.js";

// Authored CT records with independently expected pixels.
function scitex(gray: boolean) {
    const bytes = new Uint8Array(gray ? 2056 : 2060);
    bytes.set(new TextEncoder().encode("CT"), 80);
    bytes[1025] = gray ? 1 : 3; bytes[1027] = gray ? 8 : 7;
    bytes.set(new TextEncoder().encode("1.00000000E+001.00000000E+00"), 1028);
    bytes.set(new TextEncoder().encode(gray ? "000000000002000000000003" : "000000000002000000000002"), 1056);
    bytes.set(gray ? [0, 85, 170, 99, 255, 128, 64, 77] : [255, 0, 0, 255, 0, 0, 0, 17, 0, 34, 255, 51], 2048);
    return bytes;
}
const fixtures = [
    { gray: false, rgba: "ff0000ff00ff00ff0000ffff112233ff", width: 2 },
    { gray: true, rgba: "000000ff555555ffaaaaaaffffffffff808080ff404040ff", width: 3 }
];
for (const retained of [false, true]) {
    for (const fixture of fixtures) it(`reads SCT gray=${fixture.gray} (retained=${retained})`, async () => {
        const bytes = scitex(fixture.gray), before = Buffer.from(bytes);
        const files = new Map([["/in.png", bytes], ["/in.sct", bytes]]);
        const filesystem = createMemoryFuseFileSystem(); onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/in.png", bytes); await writeFuseFile(filesystem, "/in.sct", bytes);
        for (const input of ["SCT:/in.png", "sct:/in.png", "/in.sct"]) {
            const args = [input, "-depth", "8", "RGBA:/out.raw"];
            expect(retained ? await runConvertCli(args, { filesystem, cwd: "/" }) : runConvertCliSync(args, files)).toMatchObject({ exitCode: 0, stderr: "" });
            const output = retained ? await readFuseFile(filesystem, "/out.raw") : files.get("/out.raw")!;
            expect(Buffer.from(output).toString("hex")).toBe(fixture.rgba);
            const identify = ["-format", "%m %w %h", input];
            expect(retained ? await runIdentifyCli(identify, { filesystem, cwd: "/" }) : runIdentifyCliSync(identify, files))
                .toMatchObject({ exitCode: 0, stdout: `SCT ${fixture.width} 2`, stderr: "" });
        }
        for (const path of ["/in.png", "/in.sct"]) expect(Buffer.from(retained ? await readFuseFile(filesystem, path) : files.get(path)!)).toEqual(before);
    });
    it(`preserves output when SCT limits are exhausted (retained=${retained})`, async () => {
        const bytes = scitex(false), sentinel = Uint8Array.of(42);
        const files = new Map<string, Uint8Array>([["/in.png", bytes], ["/out.raw", sentinel]]);
        const filesystem = createMemoryFuseFileSystem(); onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/in.png", bytes); await writeFuseFile(filesystem, "/out.raw", sentinel);
        for (const limits of [["-limit", "memory", "0", "-limit", "map", "0", "-limit", "disk", "0"], ["-limit", "time", "0"]]) {
            const args = [...limits, "SCT:/in.png", "-depth", "8", "RGBA:/out.raw"];
            const result = retained ? await runConvertCli(args, { filesystem, cwd: "/" }) : runConvertCliSync(args, files);
            expect(result.exitCode).toBe(1);
            expect(result.stderr).toContain("limit");
            expect(retained ? await readFuseFile(filesystem, "/out.raw") : files.get("/out.raw")).toEqual(sentinel);
        }
    });
}

it("preserves the destination when SCT raster or header is invalid", async () => {
    const filesystem = createMemoryFuseFileSystem(); onTestFinished(() => filesystem.destroy());
    const invalid = scitex(false); invalid[80] = 0;
    for (const bytes of [scitex(false).subarray(0, -1), invalid]) {
        await writeFuseFile(filesystem, "/in.sct", bytes); await writeFuseFile(filesystem, "/out.raw", Uint8Array.of(42));
        const files = new Map<string, Uint8Array>([["/in.sct", bytes], ["/out.raw", Uint8Array.of(42)]]);
        const args = ["/in.sct", "-depth", "8", "RGBA:/out.raw"];
        expect(runConvertCliSync(args, files)).toMatchObject({ exitCode: 1 });
        expect(files.get("/out.raw")).toEqual(Uint8Array.of(42));
        expect(await runConvertCli(args, { filesystem, cwd: "/" })).toMatchObject({ exitCode: 1 });
        expect(await readFuseFile(filesystem, "/out.raw")).toEqual(Uint8Array.of(42));
    }
});

it("charges SCT input, decoded memory, work and output to the command owner", async () => {
    const filesystem = createMemoryFuseFileSystem(); onTestFinished(() => filesystem.destroy());
    const bytes = scitex(false), expected = Buffer.from(fixtures[0]!.rgba, "hex");
    await writeFuseFile(filesystem, "/in.png", bytes);
    let live = 0, peak = 0;
    const checkBudget = vi.fn(), inputCheck = vi.fn();
    const context: CommandContext = {
        command: "convert", args: createCommandArguments(["SCT:/in.png", "-depth", "8", "RGBA:/out.raw"]).args,
        fs: filesystem, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { write: vi.fn(async () => {}) }, stderr: { write: vi.fn(async () => {}) },
        registerCleanup(cleanup) { onTestFinished(cleanup); },
        checkBudget, inputBudget: { maxBytes: bytes.length, check: inputCheck },
        memoryBudget: { reserve(count) { live += count; peak = Math.max(peak, live); return () => { live -= count; }; } }
    };
    expect(await createConvertCommand().execute(context)).toEqual({ exitCode: 0 });
    expect(Buffer.from(await readFuseFile(filesystem, "/out.raw"))).toEqual(expected);
    expect(inputCheck).toHaveBeenCalled(); expect(checkBudget).toHaveBeenCalled();
    expect(peak).toBeGreaterThan(0); expect(live).toBe(0);
    await expect(createConvertCommand({ limits: { maxInputBytes: bytes.length - 1 } }).execute(context)).rejects.toThrow("input byte limit");
    expect(live).toBe(0);
    await expect(createConvertCommand().execute({ ...context, checkBudget() { throw new Error("work refused"); } })).rejects.toThrow("work refused");
    await expect(createConvertCommand().execute({ ...context, memoryBudget: { reserve() { throw new Error("memory refused"); } } })).rejects.toThrow("memory refused");
    bindFileOutputBudget(context, () => ({ async write() { throw new Error("output refused"); } }));
    expect(await createConvertCommand().execute(context)).toEqual({ exitCode: 1 });
    expect(context.stderr.write).toHaveBeenCalled(); expect(live).toBe(0);
    expect(Buffer.from(await readFuseFile(filesystem, "/out.raw"))).toEqual(expected);
});
