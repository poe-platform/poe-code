import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import { runConvertCli, runConvertCliSync, runIdentifyCli } from "./index.js";
import fixtures from "./fixtures/sfw-input.json" with { type: "json" };

// Authored pixels and SFW vertical flip qualified with ImageMagick 6.9.12 Q16-HDRI.
for (const retained of [false, true]) {
    it(`reads SFW94 through suffix and prefix with exact pixels (retained=${retained})`, async () => {
        for (const fixture of fixtures) for (const explicit of [false, true]) {
            const filesystem = createMemoryFuseFileSystem(); onTestFinished(() => filesystem.destroy());
            const bytes = Buffer.from(fixture.input, "hex"), before = Buffer.from(bytes);
            const format = fixture.name.startsWith("SFW") ? "SFW" : "JPEG";
            const path = `/in.${format.toLowerCase()}`, input = explicit ? `${format}:${path}` : path;
            const files = new Map<string, Uint8Array>([[path, bytes]]);
            await writeFuseFile(filesystem, path, bytes);
            const access = retained ? { filesystem, cwd: "/" } : files;
            const args = [input, "-depth", "8", "RGBA:/out.raw"];
            const result = retained ? await runConvertCli(args, access) : runConvertCliSync(args, files);
            expect(result).toMatchObject({ exitCode: 0, stderr: "" });
            expect(Buffer.from(retained ? await readFuseFile(filesystem, "/out.raw") : files.get("/out.raw")!)).toEqual(Buffer.from(fixture.expected, "hex"));
            expect(Buffer.from(retained ? await readFuseFile(filesystem, path) : files.get(path)!)).toEqual(before);
            expect(await runIdentifyCli(["-format", "%m:%w,%h;", input], access)).toMatchObject({ exitCode: 0, stdout: `${format}:8,8;`, stderr: "" });
        }
    });
    it(`preserves output on malformed SFW and resource denial (retained=${retained})`, async () => {
        const filesystem = createMemoryFuseFileSystem(); onTestFinished(() => filesystem.destroy());
        for (const limits of [[], ["-limit", "memory", "0", "-limit", "map", "0", "-limit", "disk", "0"], ["-limit", "time", "0"]]) {
            const bytes = Buffer.from(fixtures[0]!.input, "hex");
            const files = new Map<string, Uint8Array>([["/in.sfw", limits.length ? bytes : bytes.subarray(0, 44)], ["/out.raw", Uint8Array.of(42)]]);
            for (const [path, data] of files) await writeFuseFile(filesystem, path, data);
            const result = await runConvertCli([...limits, "SFW:/in.sfw", "-depth", "8", "RGBA:/out.raw"], retained ? { filesystem, cwd: "/" } : files);
            expect(result.exitCode).toBe(1);
            if (limits.length) expect(result.stderr).toContain("limit");
            expect(retained ? await readFuseFile(filesystem, "/out.raw") : files.get("/out.raw")).toEqual(Uint8Array.of(42));
        }
    });
}
