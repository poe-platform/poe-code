import { expect, it } from "vitest";

import { decodeImage } from "@poe-code/image-ast";
import { runMagickCliSync } from "./index.js";

// Exact native ImageMagick 7.1.2-35 Q16-HDRI regression vectors.

for (const depth of [8, 16, "evaluate"])
it.each([
    ["tile", "5a646eff"],
    ["background", "123456ff"],
    ["transparent", "00000000"],
    ["edge", "000a14ff"],
    ["mirror", "000a14ff"]
])(`copies the selected virtual pixel (%s, sync, ${depth})`, async (method, pixel) => {
    const pixels = Array.from({ length: 24 }, (_, i) => i * 10);
    const input = new Uint8Array([...new TextEncoder().encode(`P6\n4 2\n${depth === 16 ? 65535 : 255}\n`), ...pixels.flatMap(value => depth === 16 ? [value, value] : [value])]);
    const files = new Map([["in.ppm", input], ["out", new TextEncoder().encode("KEEP")]]);

    const args = ["in.ppm", ...(depth === "evaluate" ? ["-evaluate", "add", "0"] : []), "-background", "#123456", "-virtual-pixel", method, "-copy", "2x1-1+0", "+2+1", "PNG32:out"];
    const stderr = "";
    const result = runMagickCliSync(args, files);
    expect(result.exitCode, typeof result.stderr === "string" ? result.stderr : stderr).toBe(0);
    expect(stderr).toBe("");
    const output = files.get("out")!;
    expect(Buffer.from(decodeImage(output).data).toString("hex")).toBe(
        `000a14ff1e2832ff3c4650ff5a646eff78828cff96a0aaff${pixel}000a14ff`);
});
