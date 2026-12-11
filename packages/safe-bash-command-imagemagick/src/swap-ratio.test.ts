import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

    it.each([
        ["1,2:1", "GRBW"],
        ["2,3:1", "GRBW"],
        ["1,2:3", "GRBW"],
        ["2,1:2", "RBGW"],
        ["1,2", "RBGW"],
        ["1:2", "GRBW"]
    ])(`honors swap ratio geometry %s in sync`, async (spec, order) => {
        const existing = new TextEncoder().encode("KEEP");
        const files = new Map([["out", existing]]);

        const args = ["xc:red", "xc:lime", "xc:blue", "xc:white", "-swap", spec!, "+append", "-depth", "8", "rgb:out"];
        const result = runMagickCliSync(args, files);
        expect(result.exitCode).toBe(0);
        const output = files.get("out")!;
        const colors = { R: [255, 0, 0], G: [0, 255, 0], B: [0, 0, 255], W: [255, 255, 255] };
        expect([...output]).toEqual([...order!].flatMap(color => colors[color as keyof typeof colors]));
    });
