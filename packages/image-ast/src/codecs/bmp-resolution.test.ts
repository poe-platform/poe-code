import { expect, it } from "vitest";
import type { RgbaImage } from "../ast.js";
import { decodeBmpImage, encodeBmpImage, readBmpMetadata } from "./netpbm.js";

for (const bmpFormat of ["bmp3", "bmp4"] as const) {
    // Recorded ImageMagick 7.1.2-38 BMP pixels per meter, including truncation boundaries.
    for (const [resolution, expected] of [
        [undefined, [0, 0]],
        [{ x: 72, y: 96, unit: "inch" }, [2834, 3779]],
        [{ x: 96, y: 72, unit: "inch" }, [3779, 2834]],
        [{ x: 150, y: 300, unit: "inch" }, [5905, 11811]],
        [{ x: 28.35, y: 37.8, unit: "cm" }, [2835, 3779]],
        [{ x: 28, y: 38, unit: "cm" }, [2800, 3800]],
        [{ x: 59.06, y: 118.11, unit: "cm" }, [5906, 11811]],
        [{ x: 5906, y: 11811, unit: "meter" }, [5906, 11811]]
    ] as const) {
        it(`retains both resolution axes through ${bmpFormat} from ${resolution?.unit ?? "default"} ${resolution?.x ?? 0}x${resolution?.y ?? 0}`, () => {
            const image: RgbaImage = { width: 1, height: 1, format: "png", channels: 3, depth: "uchar", space: "srgb", density: 150, hasAlpha: false, data: Uint8Array.of(255, 0, 0, 255), ...(resolution ? { resolution } : {}) };
            const bytes = encodeBmpImage(image, { bmpFormat });
            const view = new DataView(bytes.buffer);
            expect([view.getInt32(38, true), view.getInt32(42, true)]).toEqual(expected);
            expect(readBmpMetadata(bytes).resolution).toEqual(resolution ? { x: expected[0], y: expected[1], unit: "meter" } : undefined);
            expect(encodeBmpImage(decodeBmpImage(bytes), { bmpFormat })).toEqual(bytes);
        });
    }
}
