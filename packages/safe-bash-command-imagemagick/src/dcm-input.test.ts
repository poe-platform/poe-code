import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import fixtures from "./fixtures/dcm.json" with { type: "json" };
import { runConvertCli, runConvertCliSync, runIdentifyCli, runIdentifyCliSync, runMagickCli } from "./index.js";

// Synthetic fixtures and authored RGBA, verified with ImageMagick 7.1.2-35 Q16-HDRI.
for (const { name, body, rgba } of fixtures) for (const input of ["/in.dcm", "DCM:/in.dcm"]) {
    it(`reads ${name} via ${input} in a fresh Map and retained SafeFS`, async () => {
        const bytes = Buffer.concat([Buffer.alloc(128), Buffer.from(body, "hex")]);
        const original = Buffer.from(bytes), expected = Buffer.from(rgba, "hex");
        const files = new Map<string, Uint8Array>([["/in.dcm", bytes]]);
        const args = [input, "-depth", "8", "RGBA:/out.raw"];
        expect(await runConvertCli(args, files)).toMatchObject({ exitCode: 0, stderr: "" });
        expect(Buffer.from(files.get("/out.raw")!)).toEqual(expected);
        expect(runIdentifyCliSync(["-format", "%m %w %h", input], files)).toMatchObject({ exitCode: 0, stdout: "DCM 2 2", stderr: "" });
        expect(files.get("/in.dcm")).toEqual(original);
        const filesystem = createMemoryFuseFileSystem(); onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/in.dcm", bytes);
        const retained = { filesystem, cwd: "/" };
        expect(await runMagickCli(args, retained)).toMatchObject({ exitCode: 0, stderr: "" });
        expect(Buffer.from(await readFuseFile(filesystem, "/out.raw"))).toEqual(expected);
        expect(await runIdentifyCli(["-format", "%m %w %h", input], retained)).toMatchObject({ exitCode: 0, stdout: "DCM 2 2", stderr: "" });
        expect(Buffer.from(await readFuseFile(filesystem, "/in.dcm"))).toEqual(original);
    });
}

for (const retained of [false, true]) it.each([
    ["-limit", "memory", "0", "-limit", "map", "0", "-limit", "disk", "0"],
    ["-limit", "time", "0"]
])(`denies DCM resource exhaustion without output, retained=${retained}: %j`, async (...limits) => {
    const bytes = Buffer.concat([Buffer.alloc(128), Buffer.from(fixtures[1]!.body, "hex")]);
    const files = new Map<string, Uint8Array>([["/in.dcm", bytes]]);
    const filesystem = createMemoryFuseFileSystem(); onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/in.dcm", bytes);
    const result = await runConvertCli([...limits, "DCM:/in.dcm", "-depth", "8", "RGBA:/out.raw"], retained ? { filesystem, cwd: "/" } : files);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toMatch(/resource limit|storage limit/);
    if (retained) await expect(readFuseFile(filesystem, "/out.raw")).rejects.toThrow();
    else expect(files.has("/out.raw")).toBe(false);
});

it("also supports the synchronous Map API", () => {
    const bytes = Buffer.concat([Buffer.alloc(128), Buffer.from(fixtures[1]!.body, "hex")]);
    const files = new Map<string, Uint8Array>([["/in.dcm", bytes]]);
    expect(runConvertCliSync(["DCM:/in.dcm", "-depth", "8", "RGBA:/out.raw"], files)).toMatchObject({ exitCode: 0, stderr: "" });
    expect(Buffer.from(files.get("/out.raw")!).toString("hex")).toBe(fixtures[1]!.rgba);
});
