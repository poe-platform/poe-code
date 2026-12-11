import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { runConvertCli, runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI reference pixels and metadata.

    it.each([false, true])(`applies CLAHE in CIELab through sync (metadata=%s)`, async metadata => {
        const files = new Map([["out", Buffer.from("KEEP")]]);

        const args = ["xc:#80562360", "xc:#40a0a0a0", "xc:#9070a0ea", "+append", "-colorspace", "Lab", "-clahe", "2x2+16+2",
            ...(metadata ? ["-format", "%r|%[colorspace]", "info:out"] : ["-colorspace", "sRGB", "-depth", "8", "rgba:out"])];

        const result = runConvertCliSync(args, files);
        expect(result.exitCode).toBe(0);
        const output = Buffer.from(files.get("out")!);
        expect(output.toString(metadata ? "utf8" : "hex")).toBe(metadata ? "DirectClass CIELab Alpha|CIELab" : "9b6e3a60b2ffffa0cface0ea");
    });

for (const retained of [false, true]) it(`keeps Lab samples aligned across CLAHE chunks (retained=${retained})`, async () => {
    const files = new Map<string, Uint8Array>(), fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    for (const lab of [false, true]) {
        const result = await runConvertCli(["-size", "1040x2", "gradient:#805623-#40a0a0", ...(lab ? ["-colorspace", "Lab"] : []),
            "-clahe", "16x2!+32+3", "-colorspace", "sRGB", "-depth", "8", `rgba:${lab ? "lab" : "rgb"}`],
        retained ? { filesystem: fs, cwd: "/" } : files);
        expect(result.exitCode, result.stderr).toBe(0);
    }
    const lab = retained ? await readFuseFile(fs, "/lab") : files.get("lab")!;
    const rgb = retained ? await readFuseFile(fs, "/rgb") : files.get("rgb")!;
    expect(lab).toEqual(rgb);
});
