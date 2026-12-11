import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI retains the opaque center and original page.

    it.each(["0%", "2%", "5%", "10%"])(`sync: trims near-neutral Oklch at fuzz=%s`, async fuzz => {
        const files = new Map<string, Uint8Array>();

        const argv = ["xc:#444444", "xc:#454542", "xc:#444444", "+append", "-colorspace", "Oklch",
            "-fuzz", fuzz, "-trim", "-format", "%g", "-write", "info:/geometry", "-colorspace", "sRGB", "-depth", "8", "rgba:/out"];

        let stderr = "";
        const result = runMagickCliSync(argv, files);
        if (typeof result.stderr === "string") stderr = result.stderr;
        expect(result.exitCode).toBe(0);
        const output = files.get("/out")!;
        const geometry = files.get("/geometry")!;
        expect(Buffer.from(output).toString("hex")).toBe("454542ff");
        expect(new TextDecoder().decode(geometry)).toBe("3x1+1+0");
        expect(stderr).toBe("");
    });
