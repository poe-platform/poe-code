import { createMemoryFuseFileSystem, readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";

import { runConvertCli, runMagickCli } from "./index.js";

// ImageMagick 7.1.2-35 and -38 Q16-HDRI reject +treedepth with exit 1 and no output.
for (const retained of [false, true]) {
    it.each([
        { options: ["+treedepth"], argument: 2 },
        { options: ["-treedepth", "4", "+treedepth"], argument: 4 },
        { options: ["(", "-treedepth", "4", "+treedepth", ")"], argument: 5 },
        { options: ["-treedepth", "4"], argument: 0 },
        { options: ["-treedepth", "4", "-treedepth", "0", "-quantize", "Gray", "+quantize", "-depth", "16", "+depth"], argument: 0 },
    ])(`retained=${retained}: handles $options before publishing output`, async ({ options, argument }) => {
        const input = new Uint8Array([...new TextEncoder().encode("P6\n1 1\n255\n"), 32, 64, 128]);
        const original = new TextEncoder().encode("KEEP");
        const files = new Map([["/in.ppm", input], ["/out.raw", original]]);
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        if (retained) for (const [path, bytes] of files) await writeFuseFile(filesystem, path, bytes);
        const args = ["/in.ppm", ...options, "-colors", "4", "-depth", "8", "-write", "png32:/out.gif",
            "-write", "rgba:/out.raw", "-format", "%wx%h%O:%[colorspace];", "info:/out.meta"];

        const result = retained
            ? await runMagickCli(args, { filesystem, cwd: "/" })
            : await runConvertCli(args, files);

        expect(result).toEqual({ exitCode: argument ? 1 : 0, stdout: "", stderr: argument
            ? `magick: option deprecated, unable to execute '+treedepth' at CLI arg ${argument}\n` : "" });
        expect(retained ? await readFuseFile(filesystem, "/out.raw") : files.get("/out.raw"))
            .toEqual(argument ? original : new Uint8Array([32, 64, 128, 255]));
        for (const path of ["/out.gif", "/out.meta"]) {
            if (retained && argument) await expect(statFusePath(filesystem, path)).rejects.toMatchObject({ code: "ENOENT" });
            else expect(retained ? !!await statFusePath(filesystem, path) : files.has(path)).toBe(!argument);
        }
    });
}
