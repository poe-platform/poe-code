import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";
import fixtures from "./tiff-fill-order-fixtures.json" with { type: "json" };

// Native ImageMagick 7.1.2-35 Q16-HDRI, independent of our TIFF writer:
// P6\n3 2\n255\n + RGB 123456234567345678abcdef98badc765432
// magick in.ppm -compress METHOD -define tiff:rows-per-strip=1 -define tiff:fill-order=ORDER out.tif
// Expected RGB: magick out.tif -depth 8 rgb:- (JPEG is lossy).

    it.each(fixtures)(`sync: decodes native $compression TIFF with $order FillOrder`, async ({ input, rgb }) => {
        const bytes = Uint8Array.from(Buffer.from(input, "base64"));
        const original = bytes.slice();
        const files = new Map([["/in.tif", bytes]]);
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/in.tif", bytes);
        const args = ["/in.tif", "-depth", "8", "rgb:/out.rgb"];
        const stderr = "";
        const result = runMagickCliSync(args, files);
        expect(result.exitCode, stderr).toBe(0);
        const output = files.get("/out.rgb")!;
        expect(Buffer.from(output).toString("hex")).toBe(rgb);
        expect(bytes).toEqual(original);
        expect(await readFuseFile(filesystem, "/in.tif")).toEqual(original);
    });
