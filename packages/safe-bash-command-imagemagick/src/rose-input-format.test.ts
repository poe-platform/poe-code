import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import { builtinImages } from "./builtin-images.js";
import { runMagickCli, runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: the embedded ROSE decoder reports PNM,
// while the identical P6 bytes read from a file report PPM.
for (const retained of [false, true]) {
    it(`preserves ROSE identity without relabeling PPM files (retained=${retained})`, async () => {
        const ppm = Uint8Array.from(atob(builtinImages.get("rose:")!), char => char.charCodeAt(0));
        const original = ppm.slice();
        const files = new Map([["/rose.ppm", ppm]]);
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/rose.ppm", ppm);
        const args = ["ROSE:", "/rose.ppm", "rose:", "-format", "%m:%wx%h|%r|%[channels]|%k;", "info:/out.meta"];
        const result = retained
            ? await runMagickCli(args, { filesystem: fs, cwd: "/" })
            : runMagickCliSync(args, files);
        expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
        const output = retained ? await readFuseFile(fs, "/out.meta") : files.get("/out.meta")!;
        expect(new TextDecoder().decode(output)).toBe(
            ["PNM", "PPM", "PNM"].map(format => `${format}:70x46|DirectClass sRGB |srgb  3.0|3019;`).join("")
        );
        expect(retained ? await readFuseFile(fs, "/rose.ppm") : files.get("/rose.ppm")).toEqual(original);
    });

    it.each([
        ["-limit", "memory", "0", "-limit", "map", "0", "-limit", "disk", "0"],
        ["-limit", "time", "0"]
    ])(`rejects exhausted ROSE resources without replacing output (retained=${retained}): %j`, async (...limits) => {
        const original = new TextEncoder().encode("KEEP");
        const files = new Map([["/out.meta", original]]);
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/out.meta", original);
        const args = [...limits, "ROSE:", "-format", "%m", "info:/out.meta"];
        const result = retained
            ? await runMagickCli(args, { filesystem: fs, cwd: "/" })
            : runMagickCliSync(args, files);
        expect(result.exitCode).toBe(1);
        expect(result.stderr).toContain("resource limit");
        expect(retained ? await readFuseFile(fs, "/out.meta") : files.get("/out.meta")).toEqual(original);
    });
}
