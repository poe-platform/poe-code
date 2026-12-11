import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI renders a fresh sRGB Hough canvas.

    it.each(["Lab", "sRGB"])(`renders black Hough output in sRGB after %s (sync)`, async colorspace => {
        const files = new Map<string, Uint8Array>();

        const args = ["-size", "3x2", "xc:black", "-colorspace", colorspace, "-background", "black", "-hough-lines", "1x1+3", "-depth", "8", "-write", "rgba:/pixels", "-format", "%[colorspace] %[fx:r] %[fx:g] %[fx:b]", "info:/report"];

        const result = runConvertCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const read = async (path: string) => files.get(path)!;
        expect(Buffer.from(await read("/pixels")).toString("hex")).toBe("000000ff".repeat(6));
        expect(new TextDecoder().decode(await read("/report"))).toBe("sRGB 0 0 0");
    });
