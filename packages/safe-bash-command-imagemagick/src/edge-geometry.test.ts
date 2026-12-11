import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: all four spellings use radius 1.

    it.each(["1x2", "(1)", "1%", "1", "bad", "1xjunk", ""])(`sync: validates edge radius %j before replacing output`, async radius => {
        const original = new TextEncoder().encode("KEEP");
        const files = new Map([["/out.raw", original]]);

        const args = ["xc:#405060", "xc:#506080", "xc:#203030", "+append", "-edge", radius, "-depth", "8", "rgba:/out.raw"];

        const result = runMagickCliSync(args, files);
        const valid = ["1x2", "(1)", "1%", "1"].includes(radius);
        expect(result.exitCode).toBe(valid ? 0 : 1);
        expect(result.stderr).toEqual(valid ? "" : expect.stringContaining("invalid argument for option '-edge'"));
        const output = files.get("/out.raw")!;
        expect(Buffer.from(output).toString("hex")).toBe(valid ? "000000ffc0c0ffff000000ff" : "4b454550");
    });
