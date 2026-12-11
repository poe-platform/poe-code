import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

    for (const percent of [false, true]) {
        it.each(["0%", "10%", "20%"].map(fuzz => ({
            space: "HWB", fuzz, hex: "454542ff", geometry: "1x1|3x1+1+0",
            bounds: percent ? "1x1+1+0|1,0 2,1" : "1x2+1+0|1,0 2,2", warning: "",
        })))(`sync, percent=${percent}: $space trim at $fuzz`, async test => {
            for (const output of ["rgba", "geometry", "bounds"]) {
                const files = new Map([["/out", new TextEncoder().encode("KEEP")]]);

                const argv = ["xc:#444444", "xc:#454542", "xc:#444444", "+append", "-colorspace", test.space,
                    "-fuzz", test.fuzz, ...(percent ? ["-define", "trim:percent-background=50"] : []),
                    ...(output === "bounds" ? ["-format", "%@|%[bounding-box]", "info:/out"] : ["-trim", ...(output === "rgba"
                        ? ["-colorspace", "sRGB", "-depth", "8", "rgba:/out"] : ["-format", "%wx%h|%g", "info:/out"])])];

                let stderr = "";
                const result = runMagickCliSync(argv, files);
                if (typeof result.stderr === "string") stderr = result.stderr;
                expect(result.exitCode, stderr).toBe(0);
                const bytes = files.get("/out")!;
                expect(output === "rgba" ? Buffer.from(bytes).toString("hex") : new TextDecoder().decode(bytes)).toBe(
                    output === "rgba" ? test.hex : output === "bounds" ? test.bounds : test.geometry);
                expect(stderr).toBe(test.warning);
            }
        });
    }
