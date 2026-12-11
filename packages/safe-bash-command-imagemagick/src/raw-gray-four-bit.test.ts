import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick Q16-HDRI truncates the 8-bit luma to its high nibble.

    it.each([
        { color: "#124578", depth: "4", interlace: "None", size: "1x1", hex: "30" },
        { color: "#124578", depth: "4", interlace: "Plane", size: "1x1", hex: "30" },
        { color: "#124578", depth: "8", interlace: "None", size: "1x1", hex: "3e" },
        { color: "#3e3e3e", depth: "4", interlace: "None", size: "1x1", hex: "40" },
        { color: "#124578", depth: "4", interlace: "None", size: "3x2", hex: "33303330" },
    ])(`sync: writes $color at depth $depth with $interlace interlace ($size)`, async ({ color, depth, interlace, size, hex }) => {

        const keep = new TextEncoder().encode("KEEP");

        const files = new Map([["/out", keep]]);
        const args = ["-size", size, `xc:${color}`, "-depth", depth, "-interlace", interlace, "gray:/out"];
        {
            const result = runMagickCliSync(args, files);
            expect(result.exitCode).toBe(0);
            expect(result.stderr).toBe("");
        }

        expect(Buffer.from(files.get("/out")!).toString("hex")).toBe(hex);
        expect([...files.keys()]).toEqual(["/out"]);
    });
