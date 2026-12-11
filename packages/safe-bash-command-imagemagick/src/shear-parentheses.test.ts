import { createHash } from "node:crypto";
import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

for (const geometry of ["20x15", "(20x15)"])
it(`sync: uses both enclosed shear angles for ${geometry}`, async () => {
    const files = new Map<string, Uint8Array>();

    const args = ["-size", "6x4", "xc:red", "-background", "black", "-shear", geometry,
        "-format", "%wx%h", "-write", "info:/dimensions.txt", "-depth", "8", "rgb:/out.rgb"];
    const result = runConvertCliSync(args, files);
    expect(result.exitCode).toBe(0);
    const dimensions = files.get("/dimensions.txt")!;
    const raster = files.get("/out.rgb")!;
    expect(new TextDecoder().decode(dimensions)).toBe("7x5");
    // ImageMagick 7.1.2-35 Q16-HDRI, identical for bare and parenthesized geometry.
    expect(createHash("sha256").update(raster).digest("hex")).toBe("b0eecd5331370f6d5e0d796c8c2a8b0593bac4c6ec8333fa9ca848b4ba595d00");
});
