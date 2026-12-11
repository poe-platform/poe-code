import { expect, it } from "vitest";
import { encodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

const input = encodeImage({ width: 3, height: 2,
    data: Uint8Array.from([
        255, 0, 0, 255, 0, 0, 255, 255, 255, 0, 0, 255,
        255, 0, 0, 255, 255, 0, 0, 255, 0, 255, 0, 255,
    ]), format: "tiff", space: "srgb", channels: 3, depth: "uchar", density: 72,
    hasAlpha: false, orientation: 6 }, { format: "tiff" }).data;

// Exact geometry and RGB bytes from ImageMagick 7.1.2-35 Q16-HDRI.

    for (const operation of [["-layers", "merge"], ["-mosaic"], ["-layers", "mosaic"], ["-flatten"], ["-layers", "flatten"], []]) {
        it.each([
            { name: "orientation", options: [], expected: "3x2 3x2+0+0 RightTop;" },
            { name: "auto-orient geometry", options: ["-auto-orient"], expected: "2x3 2x3+0+0 TopLeft;" },
            { name: "auto-orient pixels", options: ["-auto-orient"], expected: operation.length ? "ff0000000000ff00000000ff00ff00ff0000" : "ff0000ff0000ff00000000ff00ff00ff0000" },
        ])(`sync: ${operation.join(" ") || "input control"} preserves first frame $name`, async ({ name, options, expected }) => {
            const pixels = name === "auto-orient pixels";
            const args = ["/RightTop.tif", ...(operation.length ? ["xc:black", ...operation] : []), ...options,
                ...(pixels ? ["-depth", "8", "rgb:/out"] : ["-format", "%wx%h %g %[orientation];", "info:/out"])];
            const files = new Map([["/RightTop.tif", input], ["/out", new TextEncoder().encode("KEEP")]]);

            const result = runConvertCliSync(args, files);
            expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
            const output = files.get("/out")!;
            expect(pixels ? Buffer.from(output).toString("hex") : new TextDecoder().decode(output)).toBe(expected);
        });
    }
