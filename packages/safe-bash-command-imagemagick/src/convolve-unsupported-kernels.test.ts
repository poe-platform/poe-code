import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

    for (const operator of [["-convolve"], ["-morphology", "Convolve"], ["-morphology", "Correlate"]]) {
        it.each([
            "bad,nan", "Sobel", "Sobel:90", "Prewitt", "Roberts", "Kirsch", "Compass", "FreiChen",
            "LoG:0x1", "DoG:0,1,2", "Comet:0x1", "Square", "Disk:2", "missing:1",
            "Gaussian:1x1;Sobel", "3x3:1,0,garbage,0,1,0,0,0,1",
        ])(`sync: ${operator.join(" ")} rejects %s without replacing output`, async kernel => {
            const original = new TextEncoder().encode("KEEP");
            const files = new Map([["/out.raw", original]]);

            const argv = ["-size", "5x5", "xc:black", "-fill", "white", "-draw", "point 2,2",
                "-bias", "50%", "-define", "convolve:scale=!", ...operator, kernel, "rgb:/out.raw"];

            const result = runMagickCliSync(argv, files);
            expect(result.exitCode, result.stderr).toBe(1);
            expect(result.stderr).toContain("Invalid convolution kernel");
            const output = files.get("/out.raw")!;
            expect(output).toEqual(original);
        });
    }
