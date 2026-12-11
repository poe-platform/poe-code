import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

const colors = { R: [255, 0, 0], G: [0, 255, 0], B: [0, 0, 255], W: [255, 255, 255] };

// Native ImageMagick 7.1.2-35: signs and preceding fields disambiguate hexadecimal x.

    it.each([
        ["+0x1", "RWBG"], ["1,0x2", "RBGW"], ["1x0x2", "RBGW"],
        ["0x1", "GRBW"], ["0x2", "BGRW"], ["1,0x0", "GRBW"],
        ["1,2", "RBGW"], ["1", "RWBG"]
    ])(`resolves hexadecimal swap %s in sync`, async (spec, order) => {
        const original = new TextEncoder().encode("KEEP");
        const files = new Map([["/out", original]]);

        const args = ["xc:red", "xc:lime", "xc:blue", "xc:white", "-swap", spec!, "+append", "-depth", "8", "rgb:/out"];
        const result = runMagickCliSync(args, files);
        expect(result.exitCode).toBe(0);
        const output = files.get("/out")!;
        expect([...output]).toEqual([...order!].flatMap(color => colors[color as keyof typeof colors]));
    });
