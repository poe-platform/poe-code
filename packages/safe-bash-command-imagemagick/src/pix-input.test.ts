import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, type CommandContext } from "safe-bash-contracts/command";
import { bindFileOutputBudget } from "safe-bash-contracts/filesystem-output-budget";
import { expect, it, onTestFinished, vi } from "vitest";
import { createConvertCommand, runConvertCli, runConvertCliSync, runIdentifyCli, runIdentifyCliSync } from "./index.js";

// Independently authored packets, qualified with ImageMagick 7.1.2-35 [0].
// Unrestricted native reads and indexed 8-bit PIX are outside this contract.
const fixtures = [
    { width: 4, height: 1, hex: "00040001000000000018010000ff0100ff0001ff000001332211", rgba: "ff0000ff00ff00ff0000ffff112233ff" },
    { width: 2, height: 2, hex: "00020002000000000018010000ff0100ff0001ff000001332211", rgba: "ff0000ff00ff00ff0000ffff112233ff" },
    { width: 2, height: 2, hex: "0002000200000000001804332211", rgba: "112233ff112233ff112233ff112233ff" }
];

for (const retained of [false, true]) {
    it.each(fixtures)(`reads opaque first-frame PIX pixels and dimensions, retained=${retained}, $hex`, async ({ width, height, hex, rgba }) => {
        const bytes = Buffer.from(hex, "hex"), original = Buffer.from(bytes);
        const files = new Map<string, Uint8Array>([["/in.png", bytes]]);
        const filesystem = createMemoryFuseFileSystem(); onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/in.png", bytes);
        const identify = ["-format", "%m %w %h", "PIX:/in.png[0]"];
        expect(retained ? await runIdentifyCli(identify, { filesystem, cwd: "/" }) : runIdentifyCliSync(identify, files))
            .toMatchObject({ exitCode: 0, stderr: "", stdout: `PIX ${width} ${height}` });
        const args = ["PIX:/in.png[0]", "-depth", "8", "RGBA:/out.raw"];
        expect(retained ? await runConvertCli(args, { filesystem, cwd: "/" }) : runConvertCliSync(args, files))
            .toMatchObject({ exitCode: 0, stderr: "" });
        expect(Buffer.from(retained ? await readFuseFile(filesystem, "/out.raw") : files.get("/out.raw")!).toString("hex")).toBe(rgba);
        expect(Buffer.from(retained ? await readFuseFile(filesystem, "/in.png") : files.get("/in.png")!)).toEqual(original);
    });

    it.each([
        { args: ["-limit", "memory", "0", "-limit", "map", "0", "-limit", "disk", "0"], error: "resource limit" },
        { args: ["-limit", "time", "0"], error: "time resource limit" },
        { args: ["-limit", "width", "1"], error: "width resource limit" },
        { args: ["-limit", "height", "1"], error: "height resource limit" }
    ])(`keeps PIX resource limits and publishes no output, retained=${retained}, $args`, async ({ args, error }) => {
        const bytes = Buffer.from(fixtures[2]!.hex, "hex"), files = new Map([["/in.png", bytes]]);
        const filesystem = createMemoryFuseFileSystem(); onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/in.png", bytes);
        const command = [...args, "PIX:/in.png[0]", "-depth", "8", "RGBA:/out.raw"];
        const result = retained ? await runConvertCli(command, { filesystem, cwd: "/" }) : runConvertCliSync(command, files);
        expect(result.exitCode).toBe(1); expect(result.stderr).toContain(error);
        if (retained) await expect(readFuseFile(filesystem, "/out.raw")).rejects.toThrow();
        else expect(files.has("/out.raw")).toBe(false);
    });

    it.each([
        ["0002000200000000001800332211", "0"], // zero run
        ["0002000200000000001805332211", "0"], // overflowing run
        ["00020002000000000018043322", "0"], // truncated packet
        ["0002000200000000000804332211", "0"], // indexed depth
        [fixtures[2]!.hex, "1"]
    ])(`preserves destinations on invalid PIX input or scenes, retained=${retained}, %s [%s]`, async (hex, scene) => {
        const bytes = Buffer.from(hex, "hex"), sentinel = Uint8Array.of(42);
        const files = new Map<string, Uint8Array>([["/in.png", bytes], ["/out.raw", sentinel]]);
        const filesystem = createMemoryFuseFileSystem(); onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/in.png", bytes); await writeFuseFile(filesystem, "/out.raw", sentinel);
        const args = [`PIX:/in.png[${scene}]`, "-depth", "8", "RGBA:/out.raw"];
        expect(retained ? await runConvertCli(args, { filesystem, cwd: "/" }) : runConvertCliSync(args, files)).toMatchObject({ exitCode: 1 });
        expect(retained ? await readFuseFile(filesystem, "/out.raw") : files.get("/out.raw")).toEqual(sentinel);
        expect(Buffer.from(retained ? await readFuseFile(filesystem, "/in.png") : files.get("/in.png")!)).toEqual(Buffer.from(hex, "hex"));
    });
}

it("charges PIX input, work, memory and output to the command owner", async () => {
    const bytes = Buffer.from(fixtures[2]!.hex, "hex"), expected = Buffer.from(fixtures[2]!.rgba, "hex");
    const filesystem = createMemoryFuseFileSystem(); onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/in.png", bytes);
    let live = 0, peak = 0;
    const checkBudget = vi.fn(), inputCheck = vi.fn();
    const context: CommandContext = {
        command: "convert", args: createCommandArguments(["PIX:/in.png[0]", "-depth", "8", "RGBA:/out.raw"]).args,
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
    expect(live).toBe(0);
    expect(Buffer.from(await readFuseFile(filesystem, "/out.raw"))).toEqual(expected);
    expect(Buffer.from(await readFuseFile(filesystem, "/in.png"))).toEqual(bytes);
});
