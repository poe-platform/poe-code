import { createHash } from "node:crypto";
import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: 5x3 gradient:#103050-#d0b090, depth-8 RGB.

it.each([
    { geometry: "^10x20", dimensions: "6x5", hash: "94d0ae35fbe7e094288a7611229064eb1f5ca1c836cde316bb27ca332ccbf7ec" },
    { geometry: "10x^20", dimensions: "6x5", hash: "94d0ae35fbe7e094288a7611229064eb1f5ca1c836cde316bb27ca332ccbf7ec" },
    { geometry: "10x20", dimensions: "6x5", hash: "94d0ae35fbe7e094288a7611229064eb1f5ca1c836cde316bb27ca332ccbf7ec" },
    { geometry: "0x20", dimensions: "5x5", hash: "8ea1dc85e1fbfd2266cc5b74248f787a76191ccdc6c50e0361c1026fefb2f762" },
    { geometry: "10x0", dimensions: "6x3", hash: "fe4133184a9e8b505beae7c81febbc6c2c2a201c50ffc40ed1372f00bc1b5287" },
])(`preserves shear angles with geometry modifiers (sync): $geometry`, async ({ geometry, dimensions, hash }) => {
    const files = new Map<string, Uint8Array>();

    const args = ["-size", "5x3", "gradient:#103050-#d0b090", "-shear", geometry,
        "-format", "%wx%h", "-write", "info:/dimensions.txt", "-depth", "8", "rgb:/out.rgb"];

    const result = runConvertCliSync(args, files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const metadata = files.get("/dimensions.txt")!;
    const raster = files.get("/out.rgb")!;
    expect.soft(new TextDecoder().decode(metadata)).toBe(dimensions);
    expect(createHash("sha256").update(raster).digest("hex")).toBe(hash);
});
