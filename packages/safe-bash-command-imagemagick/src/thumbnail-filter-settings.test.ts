import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { describe, expect, it, onTestFinished } from "vitest";
import { runConvertCli, runMagickCli } from "./index.js";
import cases from "./thumbnail-filter-settings-cases.json" with { type: "json" };

const input = Buffer.concat([
    Buffer.from("P7\nWIDTH 37\nHEIGHT 29\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n"),
    Buffer.from(Array.from({ length: 37 * 29 * 4 }, (_, i) => {
        const pixel = Math.floor(i / 4), x = pixel % 37, y = Math.floor(pixel / 37);
        return [(37 * x + 19 * y) % 256, (71 * y + 11 * x) % 256, (7 * x * y) % 256, [0, 64, 128, 255][(x + y) % 4]!][i % 4]!;
    })),
]);

// Exact RGBA8 references agree in ImageMagick 7.1.2-35 and -38 Q16-HDRI.
// Cover Box-only and sample+Box reductions, plus a reduction below the Box threshold.
describe.each(["buffered", "retained"] as const)("thumbnail filter settings (%s)", mode => {
    it.each(cases)("matches every reference byte for $name", async ({ args, expected }) => {
        const files = new Map([["/in.pam", input]]);
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/in.pam", input);
        const result = mode === "buffered" ? await runConvertCli(args, files)
            : await runMagickCli(args, { filesystem: fs, cwd: "/" });
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const output = mode === "buffered" ? files.get("/out.raw")! : await readFuseFile(fs, "/out.raw");
        expect(Buffer.from(output).toString("hex")).toBe(expected);
    });
});
