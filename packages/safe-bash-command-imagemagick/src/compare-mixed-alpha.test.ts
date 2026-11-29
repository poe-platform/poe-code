import { expect, it } from "vitest";
import { MemoryFileSystem } from "@poe-code/safe-fs/core";
import { runCompareCli, runCompareCliSync } from "./index.js";

// ImageMagick 7.1.2 Q16-HDRI: associate colors with alpha, but measure only shared channels.
for (const mode of ["sync", "buffered", "retained"] as const)
for (const reverse of [false, true])
for (const [metric, expected] of Object.entries({
    RMSE: "10879.3 (0.166008)", MAE: "9594.67 (0.146405)",
    AE: "0.146405 (0.146405)", MSE: "1806.05 (0.0275586)",
    PSNR: "15.5974 (0.129979)", PAE: "16448 (0.25098)"
})) {
    it(`${mode}: ${metric} excludes unshared alpha error (reverse=${reverse})`, async () => {
        const images = ["xc:#804020", "xc:rgba(128,64,32,0.5)"];
        if (reverse) images.reverse();
        const args = ["-metric", metric, ...images, "null:"];
        const result = mode === "sync" ? runCompareCliSync(args, new Map())
            : await runCompareCli(args, mode === "buffered" ? new Map()
                : { filesystem: new MemoryFileSystem(), cwd: "/" });
        expect(result).toEqual({ exitCode: 1, stdout: "", stderr: expected });
    });
}
