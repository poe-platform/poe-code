import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import sharp from "@poe-code/image-ast";
import { expect, it, onTestFinished } from "vitest";
import { runConvertCli, runConvertCliSync } from "./index.js";
import fixtures from "./perceptible-fixtures.json" with { type: "json" };

for (const retained of [false, true]) {
    it.each(fixtures.cases)(`matches recorded Q16-HDRI $name pixels (retained=${retained})`, async ({ operations, expected }) => {
        const input = await sharp(Uint8Array.from(fixtures.pixels), { raw: { width: 3, height: 2, channels: 4 } }).png().toBuffer();
        const files = new Map([["/input.png", input]]);
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/input.png", input);
        const result = await runConvertCli(["/input.png", ...operations, "-depth", "8", "rgba:/out"], retained ? { filesystem, cwd: "/" } : files);
        expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
        expect(Array.from(retained ? await readFuseFile(filesystem, "/out") : files.get("/out")!)).toEqual(expected);
    });

    it.each(["bogus", "", "NaN", "Infinity", "1e309", "12oops", "1,2"])(`rejects invalid epsilon %j before replacing output (retained=${retained})`, async epsilon => {
        const original = new TextEncoder().encode("KEEP");
        const files = new Map([["/out.png", original]]);
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/out.png", original);
        const result = await runConvertCli(["xc:black", "-perceptible", epsilon, "/out.png"], retained ? { filesystem, cwd: "/" } : files);
        expect(result.exitCode).toBe(1);
        expect(result.stderr).toContain("invalid argument '-perceptible'");
        expect(retained ? await readFuseFile(filesystem, "/out.png") : files.get("/out.png")).toEqual(original);
    });

    it(`rejects oversized input before pixel allocation (retained=${retained})`, async () => {
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        const result = await runConvertCli(["-limit", "width", "2", "-size", "1000000000x1", "xc:black", "-perceptible", "20000", "/out.png"], retained ? { filesystem, cwd: "/" } : new Map());
        expect(result.exitCode).toBe(1);
        expect(result.stderr).toContain("resource limit");
    });
}

it("retains sub-byte quantum precision through the synchronous SDK", () => {
    const files = new Map<string, Uint8Array>();
    const result = runConvertCliSync(["xc:black", "-perceptible", "1", "-depth", "16", "-endian", "MSB", "rgb:/out"], files);
    expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
    expect(Array.from(files.get("/out")!)).toEqual([0, 1, 0, 1, 0, 1]);
});
