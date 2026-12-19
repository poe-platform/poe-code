import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";

import fixtures from "./extent-gray-alpha-fixtures.json" with { type: "json" };
import { runConvertCli, runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-38 Q16 metadata; retain the already-correct RGBA exports.
// Three 3x2 GrayAlpha MIFF inputs cover opaque, binary, and partial alpha.
for (const retained of [false, true])
for (const [index, fixture] of fixtures.entries())
it.each(fixture.cases)(`keeps GrayAlpha through neutral extent: input ${index}, retained=${retained}, $background, $geometry, $depth-bit`, async ({ background, geometry, depth, expected, rgba }) => {
    const input = Uint8Array.from(Buffer.from(fixture.input, "base64"));
    const args = ["/in.miff", "-gravity", "center", "-background", background,
        "-extent", geometry, "-depth", depth, "-endian", "MSB",
        "-format", "%wx%h %[colorspace] %[channels]", "-write", "info:/meta", "rgba:/out"];
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    const files = new Map([["/in.miff", input]]);
    if (retained) await writeFuseFile(filesystem, "/in.miff", input);
    const result = retained ? await runConvertCli(args, { filesystem, cwd: "/" }) : runConvertCliSync(args, files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    const pixels = retained ? await readFuseFile(filesystem, "/out") : files.get("/out")!;
    expect(Buffer.from(pixels).toString("hex")).toBe(rgba);
    const metadata = retained ? await readFuseFile(filesystem, "/meta") : files.get("/meta")!;
    expect(new TextDecoder().decode(metadata)).toBe(expected);
});
