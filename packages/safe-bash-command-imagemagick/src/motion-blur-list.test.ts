import { createHash } from "node:crypto";
import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

it.each(["2x1+30", "%[fx:n]x1+30", "%[fx:u[1].w/3]x1+30"])(`evaluates motion-blur geometry against the current list: %s (sync)`, async geometry => {
    const input = Buffer.concat([Buffer.from("P6\n6 4\n255\n"), Buffer.from(Array.from({ length: 72 }, (_, i) => i))]);
    const files = new Map([["/in.ppm", input]]);

    const argv = ["/in.ppm", "+clone", "-motion-blur", geometry, "-depth", "8", "rgb:/out"];

    const result = runConvertCliSync(argv, files);
    expect(result.exitCode, String(result.stderr)).toBe(0);
    expect(result.stderr).toBe("");
    const output = files.get("/out")!;
    expect(output.length).toBe(144);
    // Native ImageMagick 7.1.2-35 Q16-HDRI, including the literal radius control.
    expect(createHash("sha256").update(output).digest("hex")).toBe("ee36242ae9d973ca942380997ddeb139dddaa098fcc867540919a5d372256a3f");
});
