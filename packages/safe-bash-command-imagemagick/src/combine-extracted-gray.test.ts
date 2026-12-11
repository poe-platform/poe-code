import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI keeps extracted planes Gray after -combine.

for (const output of ["info", "rgba"] as const)
it.each([
    { input: "#12457890", space: "RGB", channel: "R", rgba: "020202ff" },
    { input: "#12457890", space: "RGB", channel: "G", rgba: "0f0f0fff" },
    { input: "#12457890", space: "RGB", channel: "A", rgba: "909090ff" },
    { input: "#808080", space: "LinearGray", channel: "R", rgba: "373737ff" },
    { input: "#12457890", space: "sRGB", channel: "R", rgba: "121212ff" },
    { input: "#12457890", space: "sRGB", channel: "A", rgba: "909090ff" }
])(`sync: recombines $space $channel as Gray (${output})`, async ({ input, space, channel, rgba }) => {

    const files = new Map<string, Uint8Array>();
    const args = [`xc:${input}`, "-colorspace", space, "-channel", channel, "-separate", "+channel", "-combine",
        ...(output === "info" ? ["-format", "%[colorspace]|%[channels]", "info:/out"]
            : ["-colorspace", "sRGB", "-depth", "8", "rgba:/out"])];

    const result = runMagickCliSync(args, files);
    expect({ ...result }).toMatchObject({ exitCode: 0, stderr: "" });
    const bytes = files.get("/out")!;
    expect(Buffer.from(bytes).toString(output === "info" ? "utf8" : "hex"))
        .toBe(output === "info" ? "Gray|gray  1.0" : rgba);
});
