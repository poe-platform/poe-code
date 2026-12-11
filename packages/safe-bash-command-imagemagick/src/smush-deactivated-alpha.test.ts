import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI reference channel metadata and RGBA8 samples.

for (const operation of ["-smush", "+smush"])
it.each([
    { name: "deactivated alpha over blue", alpha: ["-alpha", "deactivate"], background: "blue", info: "srgba 4.0|1", rgba: "0818afff" },
    { name: "deactivated alpha over transparent", alpha: ["-alpha", "deactivate"], background: "none", info: "srgba 4.0|0.470588", rgba: "12345678" },
    { name: "active alpha over blue", alpha: [], background: "blue", info: "srgba 4.0|1", rgba: "0818afff" },
])(`sync ${operation}: $name`, async ({ alpha, background, info, rgba }) => {
    const files = new Map<string, Uint8Array>();

    const argv = ["xc:#12345678", ...alpha, "-background", background, operation, "0",
        "-depth", "8", "-write", "rgba:out.rgba", "-format", "%[channels]|%[fx:a]", "info:out"];

    const result = runMagickCliSync(argv, files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toBe("");
    const metadata = files.get("out")!;
    const pixels = files.get("out.rgba")!;
    expect(new TextDecoder().decode(metadata)).toBe(info);
    expect(Buffer.from(pixels).toString("hex")).toBe(rgba);
});
