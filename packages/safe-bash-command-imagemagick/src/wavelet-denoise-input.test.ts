import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import sharp from "@poe-code/image-ast";

import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

it.each(["buffered", "sync", "retained", "magick"] as const)("rejects wavelet denoise without a current image and preserves the destination (%s)", async mode => {
    const input = await sharp({ create: { width: 8, height: 8, channels: 4, background: "red" } }).png().toBuffer();
    const original = new TextEncoder().encode("KEEP");
    for (const prefix of [[], ["input.png", "+delete"]]) {
        const files = new Map([["input.png", input], ["o.png", original]]);
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        for (const [name, bytes] of files) await writeFuseFile(fs, "/" + name, bytes);
        const args = [...prefix, "-wavelet-denoise", "6%", "input.png", "PNG32:o.png"];
        let stdout = "", stderr = "";
        const result = mode === "magick" ? { ...await createMagickCommand().execute({
            command: mode, args, cwd: "/", env: {}, fs:fs, signal: new AbortController().signal,
            stdin: (async function* () {})(),
            stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        }), stdout, stderr } : mode === "sync" ? runMagickCliSync(args, files) : await runMagickCli(args, mode === "buffered" ? files : { filesystem: fs, cwd: "/" });
        expect.soft(result.exitCode).toBe(1);
        expect.soft(result.stdout).toBe("");
        expect.soft(result.stderr).toContain("no images found for operation '-wavelet-denoise'");
        expect.soft(mode === "buffered" || mode === "sync" ? files.get("o.png") : await readFuseFile(fs, "/o.png")).toEqual(original);
    }
});
