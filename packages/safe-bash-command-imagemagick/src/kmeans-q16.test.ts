import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import fixtures from "./fixtures/kmeans-q16.json" with { type: "json" };
import { runMagickCli } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI, seed 1; two identical native recordings.
// Palette indices compact the exact RGBA16 big-endian output, without tolerance.
for (const retained of [false, true])
for (const fixture of fixtures)
it.each(fixture.cases)(`matches Q16 centroids for $name (retained=${retained})`, async ({ args, palette, indices }) => {
    const files = new Map([["/in.pam", Buffer.from(fixture.input, "hex")]]);
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    if (retained) await writeFuseFile(fs, "/in.pam", files.get("/in.pam")!);
    const result = await runMagickCli(args, retained ? { filesystem: fs, cwd: "/" } : files);
    expect(result.exitCode, result.stderr).toBe(0);
    const output = retained ? await readFuseFile(fs, "/out.raw") : files.get("/out.raw")!;
    const metadata = retained ? await readFuseFile(fs, "/out.meta") : files.get("/out.meta")!;
    expect(Buffer.from(output).toString("hex")).toBe([...indices].map(index => palette[Number(index)]).join(""));
    expect(new TextDecoder().decode(metadata)).toBe(fixture.size.join("x"));
});
