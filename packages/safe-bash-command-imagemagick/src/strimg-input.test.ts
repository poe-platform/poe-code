import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import { runConvertCli, runConvertCliSync, runMagickCli } from "./index.js";

// Retained ImageMagick 7.1.2-35 Q16-HDRI results; STRIMG samples are UTF-8 bytes.
const fixtures = [
    { text: "Hello", width: 5, rgba: "484848ff656565ff6c6c6cff6c6c6cff6f6f6fff" },
    { text: "A z!", width: 4, rgba: "414141ff202020ff7a7a7aff212121ff" },
    { text: "é", width: 2, rgba: "c3c3c3ffa9a9a9ff" }
];

for (const retained of [false, true]) {
    for (const fixture of fixtures) it(`reads STRIMG ${fixture.text} (retained=${retained})`, async () => {
        const files = new Map<string, Uint8Array>();
        const filesystem = createMemoryFuseFileSystem(); onTestFinished(() => filesystem.destroy());
        for (const prefix of ["STRIMG:", "strimg:"]) {
            const args = [prefix + fixture.text, "-depth", "8", "RGBA:/out.raw"];
            expect(retained ? await runConvertCli(args, { filesystem, cwd: "/" }) : runConvertCliSync(args, files))
                .toMatchObject({ exitCode: 0, stderr: "" });
            const bytes = retained ? await readFuseFile(filesystem, "/out.raw") : files.get("/out.raw")!;
            expect(Buffer.from(bytes).toString("hex")).toBe(fixture.rgba);
        }
        const args = [`STRIMG:${fixture.text}`, "-format", "%w %h %[colorspace]", "info:"];
        expect(retained ? await runConvertCli(args, { filesystem, cwd: "/" }) : runConvertCliSync(args, files))
            .toMatchObject({ exitCode: 0, stdout: `${fixture.width} 1 Gray`, stderr: "" });
    });

    it(`preserves ordinary grayscale input (retained=${retained})`, async () => {
        const input = new TextEncoder().encode("P5\n3 1\n255\nAz!");
        const files = new Map([["/input.pgm", input]]);
        const filesystem = createMemoryFuseFileSystem(); onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/input.pgm", input);
        const args = ["/input.pgm", "-depth", "8", "RGBA:/out.raw"];
        expect(retained ? await runConvertCli(args, { filesystem, cwd: "/" }) : runConvertCliSync(args, files))
            .toMatchObject({ exitCode: 0, stderr: "" });
        const bytes = retained ? await readFuseFile(filesystem, "/out.raw") : files.get("/out.raw")!;
        expect(Buffer.from(bytes).toString("hex")).toBe("414141ff7a7a7aff212121ff");
    });

    it(`reads STRIMG across pixel chunks through magick (retained=${retained})`, async () => {
        const files = new Map<string, Uint8Array>();
        const filesystem = createMemoryFuseFileSystem(); onTestFinished(() => filesystem.destroy());
        const args = [`STRIMG:${"A".repeat(4095)}é`, "-depth", "8", "RGBA:/out.raw"];
        expect(await runMagickCli(args, retained ? { filesystem, cwd: "/" } : files))
            .toMatchObject({ exitCode: 0, stderr: "" });
        const bytes = retained ? await readFuseFile(filesystem, "/out.raw") : files.get("/out.raw")!;
        expect(Buffer.from(bytes).toString("hex")).toBe("414141ff".repeat(4095) + "c3c3c3ffa9a9a9ff");
    });

    for (const limits of [
        ["-limit", "memory", "0", "-limit", "map", "0", "-limit", "disk", "0"],
        ["-limit", "time", "0"],
        ["-limit", "width", "1"]
    ]) it(`rejects STRIMG under ${limits.join(" ")} (retained=${retained})`, async () => {
        const sentinel = Uint8Array.of(42), files = new Map([["/out.raw", sentinel]]);
        const filesystem = createMemoryFuseFileSystem(); onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/out.raw", sentinel);
        const args = [...limits, "STRIMG:é", "-depth", "8", "RGBA:/out.raw"];
        const result = retained ? await runConvertCli(args, { filesystem, cwd: "/" }) : runConvertCliSync(args, files);
        expect(result.exitCode).toBe(1);
        expect(result.stderr).toContain("limit");
        expect(retained ? await readFuseFile(filesystem, "/out.raw") : files.get("/out.raw")).toEqual(sentinel);
    });
}
