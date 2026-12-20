import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { describe, expect, it, onTestFinished } from "vitest";

import { runConvertCli, runMagickCli } from "./index.js";

// ImageMagick 7.1.2-35 and 7.1.2-38 Q16-HDRI reject +weight, including after -weight.
const input = new TextEncoder().encode("P3\n1 1\n255\n255 0 0\n");

describe.each(["buffered", "retained"] as const)("deprecated weight (%s)", mode => {
    it.each([
        { options: ["+weight"], position: 2 },
        { options: ["-weight", "Bold", "+weight"], position: 4 },
        { options: ["(", "-weight", "700", "+weight", ")"], position: 5 }
    ])("rejects $options before creating or overwriting outputs", async ({ options, position }) => {
        const original = new TextEncoder().encode("KEEP");
        const files = new Map([["/in.ppm", input], ["/out.raw", original]]);
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        for (const [path, bytes] of files) await writeFuseFile(filesystem, path, bytes);
        const args = ["/in.ppm", ...options, "-depth", "8", "-write", "png32:/out.gif",
            "-write", "rgba:/out.raw", "-format", "%wx%h%O:%[colorspace];", "info:/out.meta"];
        const result = mode === "buffered" ? await runConvertCli(args, files)
            : await runMagickCli(args, { filesystem, cwd: "/" });
        expect(result).toEqual({ exitCode: 1, stdout: "",
            stderr: `magick: option deprecated, unable to execute '+weight' at CLI arg ${position}\n` });
        if (mode === "buffered") {
            expect(files).toEqual(new Map([["/in.ppm", input], ["/out.raw", original]]));
        } else {
            expect(await readFuseFile(filesystem, "/out.raw")).toEqual(original);
            await expect(readFuseFile(filesystem, "/out.gif")).rejects.toMatchObject({ code: "ENOENT" });
            await expect(readFuseFile(filesystem, "/out.meta")).rejects.toMatchObject({ code: "ENOENT" });
        }
    });

    it("keeps -weight and supported font resets working", async () => {
        const files = new Map([["/in.ppm", input]]);
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/in.ppm", input);
        const args = ["/in.ppm", "-weight", "Bold", "-style", "Italic", "+style", "+font", "-depth", "8", "rgba:-"];
        const result = mode === "buffered" ? await runConvertCli(args, files)
            : await runMagickCli(args, { filesystem, cwd: "/" });
        expect(result.exitCode, result.stderr).toBe(0);
        expect(result.stderr).toBe("");
        expect(result.stdoutBytes).toEqual(new Uint8Array([255, 0, 0, 255]));
    });
});
