import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import { runConvertCli, runConvertCliSync, runIdentifyCli, runIdentifyCliSync } from "./index.js";

// Independently authored CUT fixtures qualified with ImageMagick 7.1.2-35.
const fixtures = [
    { hex: "04000100000009000100015501aa01ff00", rgba: "000000ff555555ffaaaaaaffffffffff", height: 1 },
    { hex: "0400010000000600040055aaff00", rgba: "000000ff555555ffaaaaaaffffffffff", height: 1 },
    { hex: "04000200000005008211822200060004ff80400000", rgba: "111111ff111111ff222222ff222222ffffffffff808080ff404040ff000000ff", height: 2 }
];
for (const retained of [false, true]) {
    for (const fixture of fixtures) it(`reads CUT ${fixture.hex} (retained=${retained})`, async () => {
        const bytes = Buffer.from(fixture.hex, "hex"), before = Buffer.from(bytes);
        const files = new Map([["/in.png", bytes], ["/in.cut", bytes]]);
        const filesystem = createMemoryFuseFileSystem(); onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/in.png", bytes); await writeFuseFile(filesystem, "/in.cut", bytes);
        for (const input of ["CUT:/in.png", "cut:/in.png", "/in.cut"]) {
            const args = [input, "-depth", "8", "RGBA:/out.raw"];
            expect(retained ? await runConvertCli(args, { filesystem, cwd: "/" }) : runConvertCliSync(args, files)).toMatchObject({ exitCode: 0, stderr: "" });
            const output = retained ? await readFuseFile(filesystem, "/out.raw") : files.get("/out.raw")!;
            expect(Buffer.from(output).toString("hex")).toBe(fixture.rgba);
            const identify = ["-format", "%m %w %h", input];
            expect(retained ? await runIdentifyCli(identify, { filesystem, cwd: "/" }) : runIdentifyCliSync(identify, files))
                .toMatchObject({ exitCode: 0, stdout: `CUT 4 ${fixture.height}`, stderr: "" });
        }
        expect(Buffer.from(retained ? await readFuseFile(filesystem, "/in.png") : files.get("/in.png")!)).toEqual(before);
    });
    it(`preserves output when CUT limits are exhausted (retained=${retained})`, async () => {
        const bytes = Buffer.from(fixtures[0]!.hex, "hex"), sentinel = Uint8Array.of(42);
        const files = new Map<string, Uint8Array>([["/in.png", bytes], ["/out.raw", sentinel]]);
        const filesystem = createMemoryFuseFileSystem(); onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/in.png", bytes); await writeFuseFile(filesystem, "/out.raw", sentinel);
        for (const limits of [["-limit", "memory", "0", "-limit", "map", "0", "-limit", "disk", "0"], ["-limit", "time", "0"]]) {
            const args = [...limits, "CUT:/in.png", "-depth", "8", "RGBA:/out.raw"];
            const result = retained ? await runConvertCli(args, { filesystem, cwd: "/" }) : runConvertCliSync(args, files);
            expect(result.exitCode).toBe(1);
            expect(result.stderr).toContain("limit");
            expect(retained ? await readFuseFile(filesystem, "/out.raw") : files.get("/out.raw")).toEqual(sentinel);
        }
    });
}
