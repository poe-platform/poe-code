import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { runIdentifyCliSync } from "./index.js";
import fixtures from "./identify-gif-ping-fixtures.json" with { type: "json" };

// ImageMagick PerlMagick/t/input.gif and variants with transparency or a comment.

for (const options of [["-ping"], [], ["-ping", "+ping"], ["-ping", "-verbose"]])
it.each(fixtures)(`sync GIF statistics ${options}: $name`, async ({ name, base64 }) => {
    const bytes = new Uint8Array(Buffer.from(base64, "base64")), original = bytes.slice();
    const path = "/input.gif", files = new Map([[path, bytes]]), filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, path, bytes);
    const ping = options.length === 1;
    const args = [...options, "-format", "%[type]|%k|%[mean]|%[opaque]|%[channels]" + (ping ? "|%[colors]|%[k]|%[min]|%[max]|%[minima]|%[maxima]|%[median]|%[standard-deviation]|%[skewness]|%[kurtosis]|%[entropy]|%[bit-depth]" : ""), path];

    const result = runIdentifyCliSync(args, files);
    const alpha = name === "transparent";
    expect(result).toEqual({ exitCode: 0, stderr: "", stdout:
        `${ping ? "Bilevel|1|0" : `${alpha ? "PaletteAlpha|253|36546.1" : "Palette|253|26903.5"}`}|${alpha ? "False|srgba 5.0" : "True|srgb  4.0"}${ping ? `|1|1|0|0|0|0|0|0|0|0|0|${alpha ? "1" : "8"}` : ""}` });
    expect(files.get(path)).toEqual(original);
    expect(await readFuseFile(filesystem, path)).toEqual(original);
});

it(`does not decode a GIF raster for ping statistics (sync)`, async () => {
    // Structurally complete GIF with an empty raster: metadata is readable,
    // but requesting full pixels must fail.
    const bytes = Buffer.from("47494638376101000100800000000000ffffff2c00000000010001000008003b", "hex");
    const files = new Map([["/input.gif", bytes]]);

    for (const ping of [true, false]) {
        const args = [...(ping ? ["-ping"] : []), "-format", "%[type]|%k|%[mean]|%[opaque]", "/input.gif"];
        const result = runIdentifyCliSync(args, files);
        if (ping) expect(result).toEqual({ exitCode: 0, stdout: "Bilevel|1|0|True", stderr: "" });
        else expect(result.exitCode).toBe(1);
    }
});
