import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI, LC_ALL=C, MAGICK_THREAD_LIMIT=1.

it.each([false, true])(`sync: requires images before edge (loaded=%s)`, async loaded => {
    const keep = new TextEncoder().encode("KEEP");
    const files = new Map([["/out.raw", keep]]);

    const inputs = ["xc:#405060", "xc:#506080", "xc:#203030", "+append"];
    const args = [...(loaded ? inputs : []), "-edge", "1",
        ...(loaded ? [] : inputs), "-depth", "8", "rgba:/out.raw"];
    let stderr = "";
    const result = runMagickCliSync(args, files);
    stderr = typeof result.stderr === "string" ? result.stderr : stderr;
    const output = files.get("/out.raw")!;
    expect(result.exitCode, stderr).toBe(loaded ? 0 : 1);
    if (loaded) {
        expect(stderr).toBe("");
        expect(Buffer.from(output).toString("hex")).toBe("000000ffc0c0ffff000000ff");
    } else {
        expect(stderr).toContain("no images found for operation '-edge'");
        expect(output).toEqual(keep);
    }
});
