import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";

import { runConvertCli } from "./index.js";
import fixtures from "./white-balance-q16-fixtures.json" with { type: "json" };

// Authored opaque Q16 PAM; exact ImageMagick 7.1.2-35 Q16-HDRI output,
// recorded twice with -channel RGB -white-balance +channel -depth 16 -endian MSB.
for (const retained of [false, true]) {
    it.each(fixtures)(`matches every white-balanced Q16 sample at $width×$height, retained=${retained}`, async ({ input, rgba, width, height }) => {
        const files = new Map<string, Uint8Array>([["/in.pam", Buffer.from(input, "hex")]]);
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/in.pam", files.get("/in.pam")!);

        const result = await runConvertCli([
            "/in.pam", "-channel", "RGB", "-white-balance", "+channel",
            "-depth", "16", "-endian", "MSB", "-write", "rgba:/out.raw",
            "-format", "%wx%h", "info:/out.meta"
        ], retained ? { filesystem: fs, cwd: "/" } : files);

        expect({ ...result }).toEqual({ exitCode: 0, stdout: "", stderr: "" });
        const output = retained ? await readFuseFile(fs, "/out.raw") : files.get("/out.raw")!;
        const metadata = retained ? await readFuseFile(fs, "/out.meta") : files.get("/out.meta")!;
        expect(Buffer.from(metadata).toString()).toBe(`${width}x${height}`);
        expect(Buffer.from(output)).toEqual(Buffer.from(rgba, "hex"));
    });
}
