import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

    it.each([
        ["xc:red", "./red"], ["canvas:red", "./red"], ["xc:white", "./white"],
        ["xc:", "./"], ["canvas:", "./"],
    ])(`exposes inline thumbnail source properties to formatting and operators: %s (sync)`, async (input, uri) => {
        const format = "%[Thumb::Image::Width]|%[Thumb::Image::Height]|%[Thumb::Document::Pages]|%[Thumb::URI]";
        const args = ["-size", "3x2", input, "-thumbnail", "2x1", "-set", "label", format, "-format", `${format}|%[label]|%[thumb::image::width]`, "info:-"];

        let stdout = "", stderr = "";
        {
            const result = runMagickCliSync(args, new Map());
            expect(result.exitCode, result.stderr).toBe(0);
            stdout = result.stdout;
            stderr = result.stderr;
        }
        expect(stdout).toBe(`3|2|1|${uri}|3|2|1|${uri}|3`);
        expect(stderr).toBe("");
    });
