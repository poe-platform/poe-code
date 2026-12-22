import { createHash } from "node:crypto";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { describe, expect, it, onTestFinished } from "vitest";
import { runConvertCli, runMagickCli } from "./index.js";
import cases from "./resize-sincfast-cases.json" with { type: "json" };

// Exact RGBA16 big-endian references agree in ImageMagick 7.1.2-35 and -37 Q16-HDRI.
// Transparent and semitransparent samples expose single-quantum differences in
// SincFast weights and float rounding between the horizontal and vertical passes.
describe.each(["buffered", "retained"] as const)("Q16 SincFast resize (%s)", mode => {
    it.each(cases)("matches every reference byte for $name", async ({ args, input, dimensions, sha256 }) => {
        const pixels = Buffer.from(input, "hex");
        const files = new Map<string, Uint8Array>([["/in.pam", pixels]]);
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/in.pam", pixels);
        const result = mode === "buffered" ? await runConvertCli(args, files)
            : await runMagickCli(args, { filesystem: fs, cwd: "/" });
        expect(result.exitCode, result.stderr).toBe(0);
        expect(result.stderr).toBe("");
        const meta = mode === "buffered" ? files.get("/out.meta")! : await readFuseFile(fs, "/out.meta");
        expect(Buffer.from(meta).toString()).toBe(dimensions);
        const output = mode === "buffered" ? files.get("/out.raw")! : await readFuseFile(fs, "/out.raw");
        expect(createHash("sha256").update(output).digest("hex")).toBe(sha256);
    });
});
