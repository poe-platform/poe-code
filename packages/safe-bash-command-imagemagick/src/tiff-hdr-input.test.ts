import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { onTestFinished, expect, it } from "vitest";

import { runMagickCli, runMagickCliSync } from "./index.js";

for (const fixture of ["float64-predictor2-be", "float64-uncompressed"]) for (const mode of ["sync", "file"] as const) it(`preserves floating TIFF statistics and contrast via ${mode} (${fixture})`, async () => {
    const original = readFileSync(new URL(`../../image-ast/src/fixtures/tiff/${fixture}.tif`, import.meta.url));
    const args = ["/in.tif", "-format", "%[fx:minima],%[fx:maxima],%[fx:mean],%[quantum:format]", "info:"];
    const files = new Map([["/in.tif", original]]), filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/in.tif", original);
    const stats = mode === "sync" ? runMagickCliSync(args, files) : await runMagickCli(args, { filesystem:filesystem, cwd: "/" });
    expect(stats.exitCode).toBe(0);
    expect(stats.stdout).toBe("74,255,126.765,floating-point");
    const levelArgs = ["/in.tif", "-auto-level", "-depth", "8", "gray:-"];
    const leveled = mode === "sync" ? runMagickCliSync(levelArgs, files) : await runMagickCli(levelArgs, { filesystem:filesystem, cwd: "/" });
    expect(leveled.exitCode).toBe(0);
    const row = [107,123,132,115,132,132,140,132,132,132,107,132,107,132,132,107,123,115,156,148];
    expect([...leveled.stdoutBytes!.subarray(0, 20)]).toEqual(row.map(value => Math.round((value - 74) / 181 * 255)));
    const evaluateArgs = ["/in.tif", "-evaluate", "Divide", "255", "-depth", "8", "gray:-"];
    const evaluated = mode === "sync" ? runMagickCliSync(evaluateArgs, files) : await runMagickCli(evaluateArgs, { filesystem:filesystem, cwd: "/" });
    expect(evaluated.exitCode).toBe(0);
    expect([...evaluated.stdoutBytes!.subarray(0, 20)]).toEqual(row);
});
