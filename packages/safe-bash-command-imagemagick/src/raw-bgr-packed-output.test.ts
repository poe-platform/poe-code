import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: packed BGR/BGRO below 8 bits uses RGB order.
const cases = [
    ...["bgr", "bgro"].flatMap(coder => [
        { coder, depth: 4, interlace: "None", hex: "147ca3" },
        { coder, depth: 2, interlace: "None", hex: "1690" },
        { coder, depth: 8, interlace: "None", hex: "78451232abcd" },
        { coder, depth: 4, interlace: "Plane", hex: "1c4a73" },
    ]),
    { coder: "rgb", depth: 4, interlace: "None", hex: "147ca3" },
];

    it.each(cases)(`sync: writes $coder depth $depth interlace $interlace`, async ({ coder, depth, interlace, hex }) => {
        const args = ["xc:#1245789a", "xc:#cdab3243", "+append", "-depth", String(depth), "-interlace", interlace, `${coder}:/out`];
        const keep = new TextEncoder().encode("KEEP");
        const files = new Map<string, Uint8Array>([["/out", keep]]);

        const result = runMagickCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        expect([...files.keys()]).toEqual(["/out"]);
        expect(Buffer.from(files.get("/out")!).toString("hex")).toBe(hex);
    });
