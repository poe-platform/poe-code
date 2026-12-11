import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI: Gray Hald output aliases all RGB channels,
// including when only alpha is selected. Negating the cube verifies lookup writes.

for (const negate of [false, true])
for (const channel of ["R", "G", "B", "A", "RGB"])
it(`sync: Gray Hald with ${channel} selected before lookup, negate=${negate}`, async () => {
    const argv = ["xc:#4287ba83", "-channel", channel, "(", "hald:2", "-colorspace", "Gray",
        ...(negate ? ["+channel", "-negate", "-channel", channel] : []), ")", "-hald-clut", "+channel",
        "-depth", "8", "-write", "rgba:/out", "-format", "%[colorspace]|%[channels]|%[pixel:p{0,0}]", "info:"];

    const files = new Map<string, Uint8Array>();

    const result = runMagickCliSync(argv, files);
    expect(result).toEqual({ exitCode: 0, stdout: `Gray|graya 2.0|graya(${negate ? 189 : 66},${channel === "A" ? 1 : "0.513725"})`, stderr: "" });
    const bytes = files.get("/out")!;
    expect(Buffer.from(bytes).toString("hex")).toBe((negate ? "bdbdbd" : "424242") + (channel === "A" ? "ff" : "83"));
});
