import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI reference RGBA bytes.

    it.each([
        ["25x50+75", 0, "60706480"],
        ["25,50,75", 0, "60706480"],
        ["2.5e+1x5e1+75", 0, "60706480"],
        ["25x50-75", 0, "6070dc80"],
        ["(50)", 0, "80707880"],
        ["50!", 0, "80707880"],
        ["50", 0, "80707880"],
        ["bogus", 1, ""],
        ["50bogus", 1, ""],
    ] as const)(`sync: colorize geometry %s`, async (strength, exitCode, expected) => {
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        const files = new Map<string, Uint8Array>();
        const argv = ["xc:#4080a080", "-fill", "#bf605040", "-colorize", strength,
            "-depth", "8", `rgba:${"/out"}`];
        const stdout: number[] = [];

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(exitCode);
        if (exitCode !== 0) {
            expect(result.stderr).toContain("invalid argument");
            expect(stdout).toEqual([]);
            expect(files.size).toBe(0);
            await expect(readFuseFile(fs, "/out")).rejects.toThrow();
            return;
        }
        expect(result.stderr).toBe("");
        const bytes = files.get("/out")!;
        expect(Buffer.from(bytes).toString("hex")).toBe(expected);
    });
