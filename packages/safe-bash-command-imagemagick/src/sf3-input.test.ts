import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, type CommandContext } from "safe-bash-contracts/command";
import { bindFileOutputBudget } from "safe-bash-contracts/filesystem-output-budget";
import { expect, it, onTestFinished, vi } from "vitest";
import { createConvertCommand, runConvertCli, runConvertCliSync, runIdentifyCli, runIdentifyCliSync } from "./index.js";

// Headers and readback recorded with ImageMagick 7.1.2-35 Q16-HDRI.
const rgb = Buffer.from("00ff0011f21d22e53a33d85744cb7455be9166b1ae77a4cb8897e8998a05aa7d22bb703fcc635cdd5679ee4996ff3cb3", "hex");
const expected = Buffer.from("00ff00ff11f21dff22e53aff33d857ff44cb74ff55be91ff66b1aeff77a4cbff8897e8ff998a05ffaa7d22ffbb703fffcc635cffdd5679ffee4996ffff3cb3ff", "hex");
const fixtures = [
    Buffer.concat([Buffer.from("8153463300e0d00d0a0a0389ce20f9000400000004000000010000000311", "hex"), rgb]),
    Buffer.concat([Buffer.from("8153463300e0d00d0a0a037f0f4633000400000004000000010000000312", "hex"), Uint8Array.from([...rgb].flatMap(value => [value, value]))])
];

for (const [i, bytes] of fixtures.entries()) for (const input of ["/in.png", "SF3:/in.png"]) {
    it(`converts ${8 * (i + 1)}-bit ${input} in a buffered map`, () => {
        const files = new Map([["/in.png", bytes]]);
        expect(runIdentifyCliSync(["-format", "%m %w %h;", input], files)).toMatchObject({ exitCode: 0, stderr: "", stdout: "SF3 4 4;" });
        expect(runConvertCliSync([input, "-depth", "8", "RGBA:/out.raw"], files)).toMatchObject({ exitCode: 0, stderr: "" });
        expect(Buffer.from(files.get("/out.raw")!)).toEqual(expected);
    });
    it(`converts ${8 * (i + 1)}-bit ${input} in retained memory`, async () => {
        const filesystem = createMemoryFuseFileSystem(); onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/in.png", bytes);
        const retained = { filesystem, cwd: "/" };
        expect(await runIdentifyCli(["-format", "%m %w %h;", input], retained)).toMatchObject({ exitCode: 0, stderr: "", stdout: "SF3 4 4;" });
        expect(await runConvertCli([input, "-depth", "8", "RGBA:/out.raw"], retained)).toMatchObject({ exitCode: 0, stderr: "" });
        expect(Buffer.from(await readFuseFile(filesystem, "/out.raw"))).toEqual(expected);
    });
}

for (const retained of [false, true]) it.each([
    { args: ["-limit", "memory", "0", "-limit", "map", "0", "-limit", "disk", "0"], error: /resource limit|storage limit/ },
    { args: ["-limit", "time", "0"], error: /time resource limit/ },
    { args: ["-limit", "width", "3"], error: /width resource limit/ },
    { args: ["-limit", "height", "3"], error: /height resource limit/ }
])(`rejects resource exhaustion without publishing output, retained=${retained}, $args`, async ({ args, error }) => {
    const filesystem = createMemoryFuseFileSystem(); onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/in.png", fixtures[1]!);
    const files = new Map<string, Uint8Array>([["/in.png", fixtures[1]!]]);
    const result = await runConvertCli([...args, "SF3:/in.png", "-depth", "8", "RGBA:/out.raw"], retained ? { filesystem, cwd: "/" } : files);
    expect(result.exitCode).toBe(1); expect(result.stderr).toMatch(error);
    if (retained) await expect(readFuseFile(filesystem, "/out.raw")).rejects.toThrow();
    else expect(files.has("/out.raw")).toBe(false);
});

it("preserves an existing destination when SF3 raster or header is invalid", async () => {
    const filesystem = createMemoryFuseFileSystem(); onTestFinished(() => filesystem.destroy());
    const invalid = Buffer.from(fixtures[0]!); invalid[0] = 0;
    for (const bytes of [fixtures[1]!.subarray(0, -1), invalid]) {
        await writeFuseFile(filesystem, "/in.png", bytes); await writeFuseFile(filesystem, "/out.raw", Uint8Array.of(42));
        const files = new Map<string, Uint8Array>([["/in.png", bytes], ["/out.raw", Uint8Array.of(42)]]);
        const args = ["SF3:/in.png", "-depth", "8", "RGBA:/out.raw"];
        expect(runConvertCliSync(args, files)).toMatchObject({ exitCode: 1 });
        expect(files.get("/out.raw")).toEqual(Uint8Array.of(42));
        expect(await runConvertCli(args, { filesystem, cwd: "/" })).toMatchObject({ exitCode: 1 });
        expect(await readFuseFile(filesystem, "/out.raw")).toEqual(Uint8Array.of(42));
    }
});

it("charges SF3 input, decoded memory, work and output to the command owner", async () => {
    const filesystem = createMemoryFuseFileSystem(); onTestFinished(() => filesystem.destroy());
    const bytes = fixtures[1]!;
    await writeFuseFile(filesystem, "/in.png", bytes);
    let live = 0, peak = 0;
    const checkBudget = vi.fn(), inputCheck = vi.fn();
    const context: CommandContext = {
        command: "convert", args: createCommandArguments(["SF3:/in.png", "-depth", "8", "RGBA:/out.raw"]).args,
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
