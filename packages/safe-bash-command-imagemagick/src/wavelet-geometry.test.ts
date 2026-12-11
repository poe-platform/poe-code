import { createHash } from "node:crypto";
import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

it.each([
    "16383.75x0.5", "16383.75,0.5", "16383.75/0.5", "(16383.75x0.5)", "16383.75x0.5+0+0",
    "1.638375e+4x5e-1+0+0", "bogus", "x0.5"
])(`sync: matches native wavelet geometry %s`, async geometry => {
    const input = Buffer.concat([
        Buffer.from("P6\n7 5\n255\n"),
        Buffer.from(Array.from({ length: 105 }, (_, i) => (i * 41 + 51) % 256))
    ]);
    const files = new Map([["/in.ppm", input]]);

    const args = ["/in.ppm", "-wavelet-denoise", geometry, "-depth", "8", "rgb:-"];
    const stdout: number[] = [];
    let stderr = "";
    const result = runMagickCliSync(args, files);
    if (typeof result.stderr === "string") stderr = result.stderr;
    const output = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : Uint8Array.from(stdout);
    if (geometry === "bogus" || geometry === "x0.5") {
        expect(result.exitCode).toBe(1);
        expect(stderr).toContain("Invalid wavelet denoise geometry");
        expect(output).toHaveLength(0);
    } else {
        expect(result.exitCode, stderr).toBe(0);
        expect(stderr).toBe("");
        // ImageMagick 7.1.2-35 Q16-HDRI, raw row-major RGB bytes.
        expect(createHash("sha256").update(output).digest("hex")).toBe("80da667ea2dd672fcd22d6043f2bfcb0ddddcad9634f9dc0cf33b665a92d42c6");
    }
});
