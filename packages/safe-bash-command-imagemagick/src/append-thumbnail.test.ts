import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Two frames with different dimensions and animation controls.
const animation = Buffer.from("R0lGODlhAwACAPAAAPBAEAAAACH/C05FVFNDQVBFMi4wAwEDAAAh+QQIEQAAACwAAAAAAwACAAACAoRfACH5BAw1AAAALAAAAAACAAUAgBBgwAAAAAIDhI8FADs=", "base64");

// ImageMagick 7.1.2-35 Q16-HDRI uses the first source, not the appended dimensions.

    for (const direction of ["+append", "-append"]) {
        it.each([
            { name: "unequal images", inputs: ["-size", "5x3", "xc:red", "-size", "4x2", "xc:blue"], expected: "5:3:1:./red" },
            { name: "equal images", inputs: ["-size", "5x3", "xc:red", "xc:blue"], expected: "5:3:1:./red" },
            { name: "reversed images", inputs: ["-size", "5x3", "xc:red", "-size", "4x2", "xc:blue", "-reverse"], expected: "4:2:1:./blue" },
            { name: "single image", inputs: ["-size", "5x3", "xc:red"], expected: "5:3:1:./red" },
            { name: "animation", inputs: ["/pair.gif"], expected: "3:2:1:file:///pair.gif" },
        ])(`sync ${direction} retains thumbnail source metadata for $name`, async ({ inputs, expected }) => {

            const files = new Map<string, Uint8Array>([["/pair.gif", animation]]);

            const args = [...inputs, direction, "-thumbnail", "2x2", "-format",
                "%[Thumb::Image::Width]:%[Thumb::Image::Height]:%[Thumb::Document::Pages]:%[Thumb::URI]", "info:-"];

            let stdout = "", stderr = "";
            const result = runMagickCliSync(args, files);
            if (typeof result.stdout === "string") stdout = result.stdout;
            if (typeof result.stderr === "string") stderr = result.stderr;
            expect(result.exitCode, stderr).toBe(0);
            expect(stdout).toBe(expected);
            expect(stderr).toBe("");
        });
    }
