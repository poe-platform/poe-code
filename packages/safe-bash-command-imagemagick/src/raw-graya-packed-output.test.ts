import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick Q16-HDRI packed GRAYA output and separate-plane controls.
const cases = [
    { input: ["xc:#3e3e3e"], depth: 4, interlace: "None", hex: "40" },
    { input: ["xc:#3e3e3e"], depth: 4, interlace: "Plane", hex: "40f0" },
    { input: ["-size", "4x2", "xc:#3e3e3e9a"], depth: 1, interlace: "None", hex: "ffff" },
    { input: ["xc:#ffffff00", "xc:#000000ff", "+append"], depth: 4, interlace: "None", hex: "f000" },
    ...[
        { depth: 1, interlace: "None", hex: "e0" },
        { depth: 2, interlace: "None", hex: "65" },
        { depth: 4, interlace: "None", hex: "4a64" },
        { depth: 8, interlace: "None", hex: "3e9a6943" },
        { depth: 4, interlace: "Plane", hex: "4694" },
        { depth: 4, interlace: "Line", hex: "4694" },
    ].map(test => ({ ...test, input: ["xc:#3e3e3e9a", "xc:#69696943", "+append"] })),
];

    it.each(cases)(`sync: writes GRAYA $input depth $depth interlace $interlace`, async ({ input, depth, interlace, hex }) => {
        const args = [...input, "-depth", String(depth), "-interlace", interlace, "graya:/out"];
        const keep = new TextEncoder().encode("KEEP");
        const files = new Map<string, Uint8Array>([["/out", keep]]);

        const result = runMagickCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        expect([...files.keys()]).toEqual(["/out"]);
        expect(Buffer.from(files.get("/out")!).toString("hex")).toBe(hex);
    });
