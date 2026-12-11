import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI, LC_ALL=C, MAGICK_THREAD_LIMIT=1.

it.each([false, true])(`sync: requires images before sketch (loaded=%s)`, async loaded => {
    const keep = new TextEncoder().encode("KEEP");
    const files = new Map([["/out.raw", keep]]);

    const inputs = ["xc:#204060", "xc:#b06020", "+append"];
    const args = ["-seed", "42", ...(loaded ? inputs : []), "-sketch", "1x1+30",
        ...(loaded ? [] : inputs), "-depth", "8", "rgba:/out.raw"];
    let stderr = "";
    const result = runMagickCliSync(args, files);
    stderr = typeof result.stderr === "string" ? result.stderr : stderr;
    const output = files.get("/out.raw")!;
    expect(result.exitCode, stderr).toBe(loaded ? 0 : 1);
    if (loaded) {
        expect(stderr).toBe("");
        expect(Buffer.from(output).toString("hex")).toBe("4a93ddffffff70ff");
    } else {
        expect(stderr).toContain("no images found for operation '-sketch'");
        expect(output).toEqual(keep);
    }
});
