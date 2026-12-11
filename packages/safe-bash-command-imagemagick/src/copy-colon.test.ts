import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick accepts colon dimensions but rejects comma and slash separators.

for (const format of ["PNG32", "info"])
it.each([
    ["2:1", "+2+1", 0, "000a14ff1e2832ff3c4650ff5a646eff78828cff96a0aaff000a14ff1e2832ff"],
    ["1:2", "+1+0", 0, "000a14ff000a14ff3c4650ff5a646eff78828cff78828cffb4bec8ffd2dce6ff"],
    ["2x1", "+2+1", 0, "000a14ff1e2832ff3c4650ff5a646eff78828cff96a0aaff000a14ff1e2832ff"],
    ["2,1", "+2+1", 1, ""],
    ["2/1", "+2+1", 1, ""]
])(`matches native copy rectangle %s (sync, ${format})`, async (geometry, offset, exitCode, pixels) => {
    const input = new Uint8Array([...new TextEncoder().encode("P6\n4 2\n255\n"), ...Array.from({ length: 24 }, (_, i) => i * 10)]);
    const files = new Map([["in.ppm", input], ["out", new TextEncoder().encode("KEEP")]]);

    const args = ["-set", "option:src", "2x1", "-set", "option:dst", "+2+1", "in.ppm", "-copy", geometry, offset, "-format", "%w %h", `${format}:out`];
    const stderr = "";
    const result = runMagickCliSync(args, files);
    expect(result.exitCode, typeof result.stderr === "string" ? result.stderr : stderr).toBe(exitCode);
    const output = files.get("out")!;
    if (exitCode !== 0) expect(new TextDecoder().decode(output)).toBe("KEEP");
    else if (format === "info") expect(new TextDecoder().decode(output)).toBe("4 2");
    else expect(Buffer.from(decodeImage(output).data).toString("hex")).toBe(pixels);
});
