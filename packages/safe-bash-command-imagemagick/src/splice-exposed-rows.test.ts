import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI, raw RGBA8 bytes.
const cases = [
    { name: "exposed row with edge", geometry: "0x1+0-1", method: "edge", hex: "ff0000ffff0000ff" },
    { name: "exposed row with transparent", geometry: "0x1+0-1", method: "transparent", hex: "00000000ff0000ff" },
    { name: "exposed row with background", geometry: "0x1+0-1", method: "background", hex: "0000ffffff0000ff" },
    { name: "inserted band covers row", geometry: "0x1+0+0", method: "edge", hex: "0000ffffff0000ff" },
    { name: "horizontal edge extension", geometry: "1x0-1+0", method: "edge", hex: "ff0000ffff0000ff" },
    { name: "partially clipped band with edge", geometry: "0x2+0-1", method: "edge", hex: "0000ffffff0000ffff0000ff" },
    { name: "partially clipped band with transparent", geometry: "0x2+0-1", method: "transparent", hex: "0000ffff00000000ff0000ff" },
    { name: "partially clipped band with background", geometry: "0x2+0-1", method: "background", hex: "0000ffff0000ffffff0000ff" },
];

    it.each(cases)(`uses native splice virtual pixels: $name (sync)`, async ({ geometry, method, hex }) => {
        const files = new Map<string, Uint8Array>();

        const args = ["xc:red", "-background", "blue", "-virtual-pixel", method, "-splice", geometry, "-depth", "8", "rgba:/out"];

        const result = runConvertCliSync(args, files);
        expect({ exitCode: result.exitCode, stderr: result.stderr }).toEqual({ exitCode: 0, stderr: "" });
        const bytes = files.get("/out")!;
        expect(Buffer.from(bytes).toString("hex")).toBe(hex);
    });
