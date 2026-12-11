import { expect, it } from "vitest";
import { encodeImage } from "@poe-code/image-ast/portable";

import { runMagickCliSync } from "./index.js";

    it.each(["Relative", "Absolute", "Perceptual", "Saturation"])(`writes %s rendering intent in sync MIFF output`, async intent => {
        const input = encodeImage({ width: 3, height: 2, format: "png", space: "srgb", channels: 3, depth: "uchar", density: 72, hasAlpha: false,
            data: Uint8Array.of(255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 238, 0, 255, 153, 17, 119, 255, 36, 83, 132, 255) }, { format: "png" }).data;
        const files = new Map([["plain.png", input]]);

        const args = ["-intent", intent.toLowerCase(), "plain.png", "-write", "before.miff", "-intent", intent, "-write", "explicit.miff", "+intent", "reset.miff"];
        const result = runMagickCliSync(args, files);
        expect(result.exitCode).toBe(0);
        for (const path of ["before.miff", "explicit.miff", "reset.miff"]) {
            const bytes = files.get(path)!;
            const header = new TextDecoder().decode(bytes.subarray(0, bytes.indexOf(26)));
            if (path === "reset.miff") expect(header).not.toContain("rendering-intent=");
            else expect(header).toContain(`rendering-intent=${intent}\n`);

        }
    });

    it.each(["bmp", "miff"] as const)(`preserves input %s rendering intent in sync MIFF output`, async format => {
        const input = encodeImage({ width: 1, height: 1, format, space: "srgb", channels: 3, depth: "uchar", density: 72, hasAlpha: false,
            renderingIntent: "Relative", data: Uint8Array.of(255, 0, 0, 255) }, { format, bmpFormat: "bmp4" }).data;
        if (format === "bmp") new DataView(input.buffer, input.byteOffset, input.byteLength).setUint32(122, 2, true);
        const path = `input.${format}`, files = new Map([[path, input]]);

        const args = [path, "out.miff"];
        const result = runMagickCliSync(args, files);
        expect(result.exitCode).toBe(0);
        const bytes = files.get("out.miff")!;
        expect(new TextDecoder().decode(bytes.subarray(0, bytes.indexOf(26)))).toContain("rendering-intent=Relative\n");
    });
