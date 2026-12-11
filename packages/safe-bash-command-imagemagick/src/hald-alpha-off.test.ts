import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI preserves RGB and returns opaque alpha.

    it.each([
        { name: "disabled alpha", alpha: ["-alpha", "Off"] },
        { name: "enabled then disabled alpha", alpha: ["-alpha", "set", "-alpha", "Off"] },
        { name: "plain cube", alpha: [] },
        { name: "opaque cube", alpha: ["-alpha", "Opaque"] },
    ])(`sync: Hald lookup with $name`, async ({ alpha }) => {
        const argv = ["xc:#20406080", "(", "hald:2", ...alpha, ")", "-hald-clut", "+channel", "-depth", "8", "rgba:-"];

        const result = runMagickCliSync(argv, new Map());
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        expect(Buffer.from(result.stdoutBytes ?? result.stdout).toString("hex")).toBe("204060ff");
    });
