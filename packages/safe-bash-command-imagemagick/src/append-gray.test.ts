import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { runMagickCli, runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI preserves Gray and its alpha plane.

for (const direction of ["-append", "+append"])
for (const single of [false, true])
for (const separate of [false, true])
it(`preserves grayscale append channels (sync, ${direction}, single=${single}, separate=${separate})`, async () => {
    const argv = [
        ...(separate ? [] : ["-size", "2x1"]), "xc:#2060b080",
        ...(single ? [] : [...(separate ? [] : ["-size", "1x2"]), "xc:#c04020ed"]),
        "-colorspace", "Gray", direction,
        ...(separate ? ["-separate", "-format", "%wx%h;"] : ["-format", "%[colorspace] %[channels]"]), "info:/out",
    ];

    const files = new Map([["/out", new TextEncoder().encode("KEEP")]]);

    const stderr = "";
    const result = runMagickCliSync(argv, files);
    expect(result.exitCode).toBe(0);
    expect(stderr).toBe("");
    const size = single ? "1x1" : direction === "-append" ? "1x2" : "2x1";
    expect(new TextDecoder().decode(files.get("/out")))
        .toBe(separate ? `${size};${size};` : "Gray graya 2.0");
});

for (const retained of [false, true])
it.each([
    { options: ["-alpha", "off"], expected: "Gray gray  1.0" },
    { options: ["-background", "red"], expected: "sRGB srgba 4.0" },
    { options: ["xc:red"], expected: "sRGB srgba 4.0" },
])(`preserves append channel promotion (retained=${retained}): $options`, async ({ options, expected }) => {
    const argv = ["xc:#2060b080", "xc:#c04020ed", "-colorspace", "Gray", ...options,
        "-append", "-format", "%[colorspace] %[channels]", "info:/out"];
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const files = new Map<string, Uint8Array>();
    expect(await runMagickCli(argv, retained ? { filesystem: fs, cwd: "/" } : files)).toMatchObject({ exitCode: 0 });
    expect(new TextDecoder().decode(retained ? await readFuseFile(fs, "/out") : files.get("/out"))).toBe(expected);
});
