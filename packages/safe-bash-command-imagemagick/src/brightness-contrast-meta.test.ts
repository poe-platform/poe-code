import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI reference bytes.

    it.each([
        { name: "selected Meta0", selection: ["-channel", "Meta0"], color: "404040", adjust: true, expected: "5e" },
        { name: "default selection", selection: [], color: "404040", adjust: true, expected: "5e" },
        { name: "reset selection", selection: ["-channel", "R", "+channel"], color: "404040", adjust: true, expected: "5e" },
        { name: "red selection control", selection: ["-channel", "R"], color: "404040", adjust: true, expected: "40" },
        { name: "unadjusted control", selection: ["-channel", "Meta0"], color: "404040", adjust: false, expected: "40" },
        { name: "higher Meta0 sample", selection: ["-channel", "Meta0"], color: "606060", adjust: true, expected: "89" },
    ])(`sync: brightness-contrast: $name`, async ({ selection, color, adjust, expected }) => {
        const argv = ["xc:black", "-duplicate", "3", `xc:#${color}`, "-combine",
            ...selection, ...(adjust ? ["-brightness-contrast", "15x25"] : []), "+channel",
            "-channel", "Meta0", "-separate", "-depth", "8", "gray:/out"];

        const files = new Map<string, Uint8Array>();

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const hex = Buffer.from(files.get("/out")!).toString("hex");
        expect(hex).toBe(expected);
    });
