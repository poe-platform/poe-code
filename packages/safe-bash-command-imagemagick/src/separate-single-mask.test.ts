import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick Q16-HDRI: masks clip the gray plane only when red is selected.

for (const evaluate of [false, true])
for (const mask of ["region", "write", "none"])
it.each([
    { channel: "R", hex: "2797" },
    { channel: "G", hex: "4d68" },
    { channel: "B", hex: "9335" },
    { channel: "A", hex: "af60" },
    { channel: "BA", hex: "9335af60" },
    { channel: "RA", hex: mask === "none" ? "2797af60" : "2797af97" },
    { channel: "RGB", hex: mask === "none" ? "27974d689335" : "27974d979397" },
])(`sync: separates $channel under ${mask} mask, evaluate=${evaluate}`, async ({ channel, hex }) => {
    const before = mask === "region" ? ["-region", "1x1+0+0"] : mask === "write"
        ? ["(", "xc:black", "xc:white", "+append", "-write", "mpr:mm", "+delete", ")", "-write-mask", "mpr:mm"] : [];
    const after = mask === "region" ? ["+region"] : mask === "write" ? ["+write-mask"] : [];
    const argv = ["xc:#274d93af", "xc:#97683560", "+append", ...(evaluate ? ["-evaluate", "Add", "0"] : []),
        ...before, "-channel", channel, "-separate", "+channel", ...after, "+append", "-depth", "8", "gray:out"];
    const files = new Map([["out", Buffer.from("KEEP")]]);

    const result = runMagickCliSync(argv, files);
    expect({ ...result }).toEqual({ exitCode: 0, stdout: "", stderr: "" });
    const output = files.get("out")!;
    expect(Buffer.from(output).toString("hex")).toBe(hex);
});
