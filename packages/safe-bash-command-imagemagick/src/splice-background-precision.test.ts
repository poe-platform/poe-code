import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI reference samples.
const cases = [
    { source: "#123456", background: "gray(50%)", operation: "-splice", geometry: "1x0+1+0", hex: "121234345656800080008000" },
    { source: "#123456", background: "#123456789abc", operation: "-splice", geometry: "1x0+1+0", hex: "121234345656123456789abc" },
    { source: "#123456789abc", background: "gray(50%)", operation: "-splice", geometry: "1x0+1+0", hex: "123456789abc800080008000" },
    { source: "#123456", background: "gray(50%)", operation: "-extent", geometry: "2x1", hex: "121234345656800080008000" },
    { source: "#123456", background: "#808080", operation: "-splice", geometry: "1x0+1+0", hex: "121234345656808080808080" }
];

    it.each(cases)(`sync: retains $background precision for $source $operation`, async ({ source, background, operation, geometry, hex }) => {

        const files = new Map<string, Uint8Array>();
        const args = [`xc:${source}`, "-background", background, operation, geometry, "-depth", "16", "-endian", "MSB", "rgb:-"];
        {
            args[args.length - 1] = "rgb:/out";
            const result = runMagickCliSync(args, files);
            expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
            const bytes = files.get("/out")!;
            expect(Buffer.from(bytes).toString("hex")).toBe(hex);
        }
    });
