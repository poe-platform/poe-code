import { createHash } from "node:crypto";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";

import { runConvertCli, runConvertCliSync } from "./index.js";

// Recorded with @ai-ecoverse/wasm-imagemagick 7.1.2-38-1 (Q16-HDRI).
// Hash every output byte to cover palette selection and complete pixel assignment.
it.each([
    { space: "Gray", channel: "Alpha", levels: 2, negate: false, hash: "4c0d9193bffe0320ff949f1b0e9b0ebd871ab0cf86e0d679cf58f4ff1a55351c", palette: [32, 96, 160, 208, 240] },
    { space: "Gray", channel: "Alpha", levels: 2, negate: true, hash: "802df932057645f0783e9b7760f47daa2e352e1cdd7d5889f8ea124d6ea21977", palette: [32, 96, 160, 208, 240] },
    { space: "Gray", channel: "Alpha", levels: 3, negate: false, hash: "9961e146b1467d4f1c38eb910ebf276ea15176ff015abceb51d3ab689b6c346b", palette: [8, 24, 40, 56, 72, 88, 104, 120, 136, 152, 168, 184, 200, 216, 232, 248] },
    { space: "Gray", channel: "Alpha", levels: 3, negate: true, hash: "bfd6669fcbacde6bf8fd90ec63835f95e023dda8d4da6e78322a09a4295e50e8", palette: [8, 24, 40, 56, 72, 88, 104, 120, 136, 152, 168, 184, 200, 216, 232, 248] },
    { space: "Gray", channel: "Alpha", levels: 4, negate: false, hash: "c7123accd4722277b672d49818647a4ba046e4d2503301efa261d07e32e6fab1", palette: [2, 6, 10, 14, 20, 28, 36, 44, 52, 60, 68, 76, 84, 92, 100, 108, 116, 124, 132, 140, 148, 156, 164, 172, 180, 188, 196, 204, 212, 220, 228, 236, 242, 246, 250, 254] },
    { space: "Gray", channel: "Alpha", levels: 4, negate: true, hash: "30d569c885388ef6a3903465aa4d989664721195dd53aa5bb99d33991b68ec92", palette: [2, 6, 10, 14, 20, 28, 36, 44, 52, 60, 68, 76, 84, 92, 100, 108, 116, 124, 132, 140, 148, 156, 164, 172, 180, 188, 196, 204, 212, 220, 228, 236, 242, 246, 250, 254] },
    { space: "sRGB", channel: "Red", levels: 2, negate: false, hash: "810eec27b9e4bee83f3b891a2c52f755ab88fbc55115ec3c808e0061f68c1f96" },
    { space: "sRGB", channel: "Red", levels: 2, negate: true, hash: "e6ab42504cd45ae0615d28f0a2dd5841daf54b662e5a38a7e973086c75bbe92c" },
    { space: "sRGB", channel: "Red", levels: 3, negate: false, hash: "27740982c9aa93357c2cb5d86d8c6f0b3f46dce41e0f795f5ad4fdc77d438089" },
    { space: "sRGB", channel: "Red", levels: 3, negate: true, hash: "3169dd956cea4b4751ce45f2d630e113cc9befd1ab2e4edb09122160b16def05" },
    { space: "sRGB", channel: "Red", levels: 4, negate: false, hash: "20e4cdb818319ad2cead13b52d5fbdfa63e973d07ee45f98377dd7ff5e196228" },
    { space: "sRGB", channel: "Red", levels: 4, negate: true, hash: "7a070997ecf55e02c095906acd29582a97b152da3bb08c8d7d57ba813122493a" },
    { space: "sRGB", channel: "Alpha", levels: 2, negate: false, hash: "c38caa93b2be839ae4f9e79569956427293c949ea4afe493c92105b92ac27676" },
    { space: "sRGB", channel: "Alpha", levels: 2, negate: true, hash: "26143873be9a8ab10b2eeada1e789376c04047808e74838645fe8e6734c298bb" },
    { space: "sRGB", channel: "Alpha", levels: 3, negate: false, hash: "1bb9fa96a1d7937de5d51722176c159a7a27511deb880f34fd4ab3817825eb12" },
    { space: "sRGB", channel: "Alpha", levels: 3, negate: true, hash: "65198eb5f974cf7aeb89f6e0dbce771313ea4f297e771151424b4cdca8d6d425" },
    { space: "sRGB", channel: "Alpha", levels: 4, negate: false, hash: "4c0b709b28d8138b389765b065d65d3d4ac65bddd93a532f29b16600befd8489" },
    { space: "sRGB", channel: "Alpha", levels: 4, negate: true, hash: "b891749b9157b8ab15a28e514092b9bca7a8665dd4b09f54b14825c0f3f60534" }
])("prunes $space $channel at $levels levels, negate=$negate", ({ space, channel, levels, negate, hash, palette }) => {
    const input = Buffer.concat([
        Buffer.from(`id=ImageMagick version=1.0\nclass=DirectClass colors=0 matte=True\ncolumns=16 rows=16 depth=8\ncolorspace=${space} compression=None\n\f\n:\x1a`),
        Buffer.from(Array.from({ length: 256 }, (_, i) => space === "Gray" ? [i, 255] : [i, i * 37 % 256, i * 73 % 256, 255]).flat())
    ]);
    const files = new Map([["/in.miff", input]]);
    const result = runConvertCliSync(["/in.miff", "-channel", channel, "+dither", "-posterize", String(levels),
        ...(negate ? ["-negate"] : []), "-depth", "8", `${space === "Gray" ? "graya" : "rgba"}:/out`], files);
    expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
    const output = files.get("/out")!;
    if (palette) expect([...new Set(output.filter((_, i) => i % 2 === 0))]).toEqual(palette);
    expect(createHash("sha256").update(output).digest("hex")).toBe(hash);
});

it("preserves the Alpha-only ramp through retained storage", async () => {
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    const input = Buffer.concat([
        Buffer.from("id=ImageMagick version=1.0\nclass=DirectClass colors=0 matte=True\ncolumns=16 rows=16 depth=8\ncolorspace=Gray compression=None\n\f\n:\x1a"),
        Buffer.from(Array.from({ length: 256 }, (_, i) => [i, 255]).flat())
    ]);
    await writeFuseFile(filesystem, "/in.miff", input);
    const result = await runConvertCli(["/in.miff", "-channel", "Alpha", "+dither", "-posterize", "2", "-depth", "8", "graya:/out"], { filesystem, cwd: "/" });
    expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
    expect(createHash("sha256").update(await readFuseFile(filesystem, "/out")).digest("hex"))
        .toBe("4c0d9193bffe0320ff949f1b0e9b0ebd871ab0cf86e0d679cf58f4ff1a55351c");
});

it.each([
    { width: 7, height: 5, colors: 2, hash: "df1b64eb5a98072fb8e37d03cf91f715afdb5efe843d8886ff2eab727b0da707" },
    { width: 7, height: 5, colors: 4, hash: "8cf64ee88e148a196f81e814b5848b72a693cc06bbdb989c2013571477d2044d" },
    { width: 17, height: 13, colors: 2, hash: "a6dc66ccf5be9cbe6f936a7b3195fcbc8c4a78dee1a59fa24365a9b5ab2fffcf" },
    { width: 17, height: 13, colors: 4, hash: "c3fa3e301cfefc8db92831503335061ceac01675878cd25d9c24c329e4c93b95" },
])("prunes $width x $height opaque RGB to $colors colors", ({ width, height, colors, hash }) => {
    const pixels = Buffer.alloc(width * height * 8);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        const rgba = [[0, 20000, 40000, 65535][x % 4]!, [0, 32768, 65535][y % 3]!, (x + y) % 2 * 65535, 65535];
        rgba.forEach((value, channel) => pixels.writeUInt16BE(value, ((y * width + x) * 4 + channel) * 2));
    }
    const input = Buffer.concat([Buffer.from(`P7\nWIDTH ${width}\nHEIGHT ${height}\nDEPTH 4\nMAXVAL 65535\nTUPLTYPE RGB_ALPHA\nENDHDR\n`), pixels]);
    const files = new Map([["/in.pam", input]]);
    const result = runConvertCliSync(["/in.pam", "-alpha", "off", "+dither", "-colors", String(colors), "-depth", "16", "-endian", "MSB", "rgba:/out"], files);
    expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
    expect(createHash("sha256").update(files.get("/out")!).digest("hex")).toBe(hash);
});

it.each([
    { alpha: [255, 255, 255, 255, 255, 255], hash: "4e0978efe6f493b8b7f170945ade97f76bfe036a60f6f74b57f1008619201969" },
    { alpha: [0, 1, 127, 128, 254, 255], hash: "20772913c8df2a399dc7858e0dbf61766820f6c8bd091780f87b9334d40482ef" }
])("assigns a small two-color palette with alpha $alpha", ({ alpha, hash }) => {
    const rgb = [[32, 64, 96], [255, 0, 0], [0, 255, 0], [0, 0, 255], [32, 64, 96], [255, 255, 255]];
    const input = Buffer.concat([
        Buffer.from("P7\nWIDTH 3\nHEIGHT 2\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n"),
        Buffer.from(rgb.flatMap((pixel, i) => [...pixel, alpha[i]!]))
    ]);
    const files = new Map([["/in.pam", input]]);
    const result = runConvertCliSync(["/in.pam", "+dither", "-colors", "2", "-depth", "16", "-endian", "MSB", "rgba:/out"], files);
    expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
    expect(createHash("sha256").update(files.get("/out")!).digest("hex")).toBe(hash);
});
