import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

    it.each([false, true])(`identifies the undersized input when shaving (sync, quiet=%s)`, async quiet => {

        const argv = [...(quiet ? ["-quiet"] : []), "-size", "9x9", "xc:red", "-size", "3x2", "xc:blue",
            "-shave", "2x1", "-format", "%wx%h;", "info:-"];

        const result = runMagickCliSync(argv, new Map());
        expect(result.exitCode).toBe(0);
        expect(result.stdout).toBe("5x7;3x2;");
        expect(result.stderr).toBe(quiet ? "" : "magick: geometry does not contain image 'blue'\n");
    });
