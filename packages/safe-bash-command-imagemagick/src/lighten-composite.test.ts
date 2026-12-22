import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it } from "vitest";

import { runConvertCli, runMagickCli } from "./index.js";
import fixtures from "./lighten-composite-fixtures.json" with { type: "json" };

// Recorded ImageMagick 7.1.2-37 Q16-HDRI RGBA16 big-endian output.
// Includes zero, one-quantum, partial and opaque alpha in both operands.
it.each(fixtures)("Lighten $name matches native straight RGB and alpha", async ({ args, files: inputs, expected }) => {
    const files = new Map(Object.entries(inputs).map(([path, hex]) => [path, Buffer.from(hex, "hex")]));
    expect(await runConvertCli(args, files)).toEqual({ exitCode: 0, stdout: "", stderr: "" });
    for (const [path, hex] of Object.entries(expected))
        expect(Buffer.from(files.get(path)!).toString("hex")).toBe(hex);
});

it("Lighten preserves Q16 samples through the memory filesystem", async () => {
    const { args, files, expected } = fixtures[0]!;
    const filesystem = createMemoryFuseFileSystem();
    for (const [path, hex] of Object.entries(files))
        await writeFuseFile(filesystem, path, Buffer.from(hex, "hex"));
    expect(await runMagickCli(args, { filesystem, cwd: "/" })).toEqual({ exitCode: 0, stdout: "", stderr: "" });
    for (const [path, hex] of Object.entries(expected))
        expect(Buffer.from(await readFuseFile(filesystem, path)).toString("hex")).toBe(hex);
});
