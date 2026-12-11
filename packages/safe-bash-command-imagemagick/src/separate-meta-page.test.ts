import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Complete output from ImageMagick 7.1.2-35 Q16-HDRI, including the red-channel control.

    it.each(["Meta0", "R"])(`sync: preserves the virtual page when separating %s`, async channel => {
        const argv = ["-size", "3x2", "xc:black", "-duplicate", "3", "gradient:black-white", "-combine",
            "-repage", "9x8+3+2", "-channel", channel, "-separate", "+channel", "-format", "%wx%h:%g", "info:-"];

        const result = runMagickCliSync(argv, new Map());
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        expect(result.stdout).toBe("3x2:9x8+3+2");
    });
