import { createCommandArguments, type CommandContext } from "safe-bash-contracts/command";
import { bindFileOutputBudget } from "safe-bash-contracts/filesystem-output-budget";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished, vi } from "vitest";
import { createConvertCommand, runConvertCli, runConvertCliSync, runIdentifyCli } from "./index.js";
// GIMP XCF v0: all integers and absolute offsets are big endian, 32 bits.
// Retained 2x2 fixtures qualified with ImageMagick 7.1.2-35 Q16-HDRI.
function xcfFixture(alpha = true): Uint8Array {
    const bytes = new Uint8Array(alpha ? 173 : 168), view = new DataView(bytes.buffer);
    bytes.set(new TextEncoder().encode("gimp xcf file\0"));
    const words = (offset: number, ...values: number[]) => values.forEach((value, i) => view.setUint32(offset + i * 4, value));
    words(14, 2, 2, 0); // Canvas width, height, RGB base type.
    words(26, 17, 1); bytes[34] = 1; // Compression property: one byte, RLE.
    words(35, 0, 0, 55, 0, 0); // Property end, layer offset, layer/channel list ends.
    words(55, 2, 2, alpha ? 1 : 0, 6); // Layer dimensions/type and name length.
    bytes.set(new TextEncoder().encode("layer\0"), 71);
    words(77, 6, 4, 255, 8, 4, 1, 0, 0); // Full opacity, visible, property end.
    words(109, 117, 0); // Hierarchy offset, no mask.
    words(117, 2, 2, alpha ? 4 : 3, 137, 0); // Hierarchy and level-offset list.
    words(137, 2, 2, 153, 0); // Full-size level and tile-offset list.
    // Each plane is a literal packet: 256 - 252 = four samples.
    bytes.set([252, 255, 0, 0, 23, 252, 0, 255, 0, 71, 252, 0, 0, 255, 139], 153);
    if (alpha) bytes.set([252, 255, 128, 64, 0], 168);
    return bytes;
}
const xcfRgba = "ff0000ff00ff00800000ff4017478b00";
const xcfRgb = "ff0000ff00ff00ff0000ffff17478bff";


for (const route of ["sync", "map", "retained"]) for (const alpha of [false, true]) {
    it(`reads XCF through suffix and prefix (${route}, alpha=${alpha})`, async () => {
        const bytes = xcfFixture(alpha), before = bytes.slice();
        const filesystem = createMemoryFuseFileSystem(); onTestFinished(() => filesystem.destroy());
        for (const input of ["/in.xcf", "XCF:/in.xcf", "xcf:/in.bin"]) {
            const files = new Map([["/in.xcf", bytes], ["/in.bin", bytes]]);
            await writeFuseFile(filesystem, "/in.xcf", bytes); await writeFuseFile(filesystem, "/in.bin", bytes);
            const access = route === "retained" ? { filesystem, cwd: "/" } : files;
            const args = [input, "-depth", "8", "RGBA:/out.raw"];
            expect(route === "sync" ? runConvertCliSync(args, files) : await runConvertCli(args, access)).toMatchObject({ exitCode: 0, stderr: "" });
            const output = route === "retained" ? await readFuseFile(filesystem, "/out.raw") : files.get("/out.raw")!;
            expect(Buffer.from(output).toString("hex")).toBe(alpha ? xcfRgba : xcfRgb);
            expect(await runIdentifyCli(["-format", "%m %w %h", input], access)).toMatchObject({ exitCode: 0, stdout: "XCF 2 2", stderr: "" });
            expect(route === "retained" ? await readFuseFile(filesystem, "/in.xcf") : files.get("/in.xcf")).toEqual(before);
        }
    });
}

it("preserves the destination when XCF raster or header is invalid", async () => {
    const filesystem = createMemoryFuseFileSystem(); onTestFinished(() => filesystem.destroy());
    const invalid = xcfFixture(); invalid[0] = 0;
    for (const bytes of [xcfFixture().subarray(0, -1), invalid]) {
        await writeFuseFile(filesystem, "/in.xcf", bytes); await writeFuseFile(filesystem, "/out.raw", Uint8Array.of(42));
        const files = new Map<string, Uint8Array>([["/in.xcf", bytes], ["/out.raw", Uint8Array.of(42)]]);
        const args = ["/in.xcf", "-depth", "8", "RGBA:/out.raw"];
        expect(runConvertCliSync(args, files)).toMatchObject({ exitCode: 1 });
        expect(files.get("/out.raw")).toEqual(Uint8Array.of(42));
        expect(await runConvertCli(args, { filesystem, cwd: "/" })).toMatchObject({ exitCode: 1 });
        expect(await readFuseFile(filesystem, "/out.raw")).toEqual(Uint8Array.of(42));
    }
});

it("charges XCF input, decoded memory, work and output to the command owner", async () => {
    const filesystem = createMemoryFuseFileSystem(); onTestFinished(() => filesystem.destroy());
    const bytes = xcfFixture(), expected = Buffer.from(xcfRgba, "hex");
    await writeFuseFile(filesystem, "/in.png", bytes);
    let live = 0, peak = 0;
    const checkBudget = vi.fn(), inputCheck = vi.fn();
    const context: CommandContext = {
        command: "convert", args: createCommandArguments(["XCF:/in.png", "-depth", "8", "RGBA:/out.raw"]).args,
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

for (const retained of [false, true]) it(`rejects exhausted XCF limits without output (retained=${retained})`, async () => {
    const bytes = xcfFixture(), filesystem = createMemoryFuseFileSystem(); onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/in.xcf", bytes);
    for (const limits of [["-limit", "memory", "0", "-limit", "map", "0", "-limit", "disk", "0"], ["-limit", "time", "0"]]) {
        const files = new Map([["/in.xcf", bytes]]);
        const result = await runConvertCli([...limits, "XCF:/in.xcf", "-depth", "8", "RGBA:/out.raw"], retained ? { filesystem, cwd: "/" } : files);
        expect(result.exitCode).toBe(1); expect(result.stderr).toContain("limit");
        if (retained) await expect(readFuseFile(filesystem, "/out.raw")).rejects.toThrow();
        else expect(files.has("/out.raw")).toBe(false);
        expect(retained ? await readFuseFile(filesystem, "/in.xcf") : files.get("/in.xcf")).toEqual(bytes);
    }
});
