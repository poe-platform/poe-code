import { readFileSync } from "node:fs";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";

import { runConvertCli, runMagickCli } from "./index.js";

// Recorded ImageMagick 7.1.2-37 Q16-HDRI RGBA16 output, including zero,
// one-quantum, partial, and opaque alpha in both operands.
const cases: { name: string; args: string[]; files: Record<string, string>; expected: Record<string, string> }[] = JSON.parse(
    readFileSync(new URL("./fixtures/compose-darken.json", import.meta.url), "utf8")
);

it.each(cases)("Darken matches native RGBA16 for $name", async ({ args, files: input, expected }) => {
    const files = new Map<string, Uint8Array>(Object.entries(input).map(([path, hex]) => [path, Buffer.from(hex, "hex")]));
    const result = await runConvertCli(args, files);
    expect(result, result.stderr).toMatchObject({ exitCode: 0, stderr: "" });
    for (const [path, hex] of Object.entries(expected)) {
        expect(Buffer.from(files.get(path)!).toString("hex")).toBe(hex);
    }
});

it("Darken preserves the same RGBA16 samples through retained filesystem storage", async () => {
    const { args, files, expected } = cases[2]!;
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    for (const [path, hex] of Object.entries(files)) await writeFuseFile(filesystem, path, Buffer.from(hex, "hex"));
    const result = await runMagickCli(args, { filesystem, cwd: "/" });
    expect(result, result.stderr).toMatchObject({ exitCode: 0, stderr: "" });
    for (const [path, hex] of Object.entries(expected)) {
        expect(Buffer.from(await readFuseFile(filesystem, path)).toString("hex")).toBe(hex);
    }
});
