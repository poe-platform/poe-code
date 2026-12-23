import { decodeImage, readImageMetadata } from "@poe-code/image-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import fixture from "./fixtures/ashlar.json" with { type: "json" };
import { runConvertCli, runMagickCliSync } from "./index.js";

for (const route of ["sync", "map", "retained"] as const) {
    it.each(fixture.cases)(`${route}: renders native ASHLAR geometry and pixels for $args`, async ({ args, png }) => {
        const files = new Map(Object.entries(fixture.inputs).map(([path, hex]) => [path, Uint8Array.from(Buffer.from(hex, "hex"))]));
        let output: Uint8Array;
        if (route === "retained") {
            const fs = createMemoryFuseFileSystem();
            onTestFinished(() => fs.destroy());
            for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
            expect(await runConvertCli(args, { filesystem: fs, cwd: "/" })).toMatchObject({ exitCode: 0, stderr: "" });
            output = await readFuseFile(fs, "/out.png");
            expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(["a8.pam", "b8.pam", "out.png"]);
        } else {
            expect(route === "sync" ? runMagickCliSync(args, files) : await runConvertCli(args, files)).toMatchObject({ exitCode: 0, stderr: "" });
            expect([...files.keys()]).toEqual(["/a8.pam", "/b8.pam", "/out.png"]);
            output = files.get("/out.png")!;
        }
        const expected = Buffer.from(png, "hex");
        const { width, height } = readImageMetadata(expected);
        expect(readImageMetadata(output)).toMatchObject({ width, height, format: "png" });
        const actualPixels = decodeImage(output), expectedPixels = decodeImage(expected);
        expect(actualPixels.data).toEqual(expectedPixels.data);
        expect(actualPixels.data16).toEqual(expectedPixels.data16);
    });
}

for (const retained of [false, true]) {
    it.each([
        { options: ["-limit", "width", "32"], target: "ASHLAR:/out.png[64x64+0+0]", error: "width resource limit" },
        { options: ["-limit", "height", "32"], target: "ASHLAR:/out.png[64x64+0+0]", error: "height resource limit" },
        { options: ["-limit", "memory", "1KiB", "-limit", "disk", "0"], target: "ASHLAR:/out.png[64x64+0+0]", error: "resource limit" },
        { options: [], target: "ASHLAR:/out.png[999999999x999999999]", error: "resource limits" },
        { options: [], target: "ASHLAR:/out.png[0x64]", error: "geometry" },
        { options: [], target: "ASHLAR:/out.png[4x4+3+3]", error: "unable to fit" },
        { options: ["-size", "64x64"], target: "ASHLAR:/out.png", error: "geometry" }
    ])(`retained=${retained}: rejects $target $options before writing`, async ({ options, target, error }) => {
        const files = new Map(Object.entries(fixture.inputs).map(([path, hex]) => [path, Uint8Array.from(Buffer.from(hex, "hex"))]));
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
        const result = await runConvertCli([...options, "/a8.pam", "/b8.pam", target], retained ? { filesystem: fs, cwd: "/" } : files);
        expect(result.exitCode).toBe(1);
        expect(result.stderr).toContain(error);
        expect([...files.keys()]).toEqual(["/a8.pam", "/b8.pam"]);
        expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(["a8.pam", "b8.pam"]);
    });

    it(`retained=${retained}: intermediate ASHLAR writes preserve the input sequence`, async () => {
        const files = new Map(Object.entries(fixture.inputs).map(([path, hex]) => [path, Uint8Array.from(Buffer.from(hex, "hex"))]));
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
        const result = await runConvertCli(["/a8.pam", "/b8.pam", "-write", "ashlar:/out.png[64x64+0+0]", "-format", "%wx%h;", "info:"], retained ? { filesystem: fs, cwd: "/" } : files);
        expect(result).toMatchObject({ exitCode: 0, stderr: "", stdout: "3x3;3x3;" });
        const output = retained ? await readFuseFile(fs, "/out.png") : files.get("/out.png")!;
        expect(decodeImage(output).data16).toEqual(decodeImage(Buffer.from(fixture.cases[0]!.png, "hex")).data16);
    });
}
