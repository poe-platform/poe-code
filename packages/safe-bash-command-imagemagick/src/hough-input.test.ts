// Legacy convert defers leading operators; convert-option-order.test.ts covers that contract.

import { expect, it } from "vitest";
import { encodeImage } from "@poe-code/image-ast/portable";

import { runMagickCliSync } from "./index.js";

    it.each(["before input", "after delete", "empty group", "after input"])(`requires a current image for Hough lines (%s, sync)`, async placement => {
        const { data } = encodeImage({
            width: 3, height: 2, data: Uint8Array.from({ length: 24 }, (_, index) => index % 4 === 3 ? 255 : 0),
            format: "tiff", space: "srgb", channels: 3, depth: "uchar", density: 72, hasAlpha: false, orientation: 6
        }, { format: "tiff" });
        const files = new Map([["/input.tiff", data]]);

        const operation = ["-hough-lines", "1x1+3"];
        const args = placement === "before input" ? [...operation, "/input.tiff"]
            : placement === "after delete" ? ["/input.tiff", "+delete", ...operation, "/input.tiff"]
            : placement === "empty group" ? ["/input.tiff", "(", ...operation, "/input.tiff", ")"]
            : ["/input.tiff", ...operation];
        args.push("-format", "%wx%h", "info:");

        const result = runMagickCliSync(args, files);
        const valid = placement === "after input";
        expect.soft(result.exitCode).toBe(valid ? 0 : 1);
        expect.soft(result.stdout).toBe(valid ? "3x2" : "");
        if (valid) expect.soft(result.stderr).toBe("");
        else expect.soft(result.stderr).toContain("no images found for operation '-hough-lines'");
    });
