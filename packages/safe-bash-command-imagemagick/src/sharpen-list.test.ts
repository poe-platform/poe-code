import { createHash } from "node:crypto";
import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

it.each(["2x1", "%[fx:n]x1", "%[fx:u[1].w/3]x1"])(`expands sharpen radius against the image list (sync): %s`, async geometry => {
    const input = new Uint8Array([...new TextEncoder().encode("P6\n6 4\n255\n"), ...Array.from({ length: 72 }, (_, i) => i)]);

    const files = new Map([["/in.ppm", input]]);

    const argv = ["/in.ppm", "+clone", "-sharpen", geometry, "-depth", "8", "rgb:/out"];

    const result = runMagickCliSync(argv, files);
    expect(result.exitCode, String(result.stderr)).toBe(0);
    expect(result.stderr).toBe("");
    const bytes = files.get("/out")!;
    // ImageMagick 7.1.2-35 Q16-HDRI: both expressions resolve to the literal radius 2.
    expect(bytes.length).toBe(144);
    expect(createHash("sha256").update(bytes).digest("hex")).toBe("24f54693ce50b5e75dfeb7f9c8518694474aa05a9b1ec0bbd1b1598731d7965c");
});
