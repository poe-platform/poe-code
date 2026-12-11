import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI: the shadow border only copies selected meta channels.

    for (const sample of [0xc0, 0x30]) it.each([
        { selection: ["-channel", "R"], shadow: true, preserved: false },
        { selection: ["-channel", "A"], shadow: true, preserved: false },
        { selection: ["-channel", "All"], shadow: true, preserved: false },
        { selection: ["-channel", "Meta0"], shadow: true, preserved: true },
        { selection: ["-channel", "R,Meta0"], shadow: true, preserved: true },
        { selection: [], shadow: true, preserved: true },
        { selection: ["-channel", "Default"], shadow: true, preserved: true },
        { selection: ["-channel", "R", "+channel"], shadow: true, preserved: true },
        { selection: ["-channel", "R"], shadow: false, preserved: true },
    ])(`honors $selection for Meta0 with shadow=$shadow (sync, sample=${sample})`, async ({ selection, shadow, preserved }) => {
        const files = new Map<string, Uint8Array>();

        const args = ["-size", "3x2", "xc:#404040", "-duplicate", "3", `xc:#${sample.toString(16).repeat(3)}`,
            "-combine", ...selection, ...(shadow ? ["-shadow", "60x1+2+1"] : []), "+channel",
            "-channel", "Meta0", "-separate", "+channel", "-depth", "8", "-write", "gray:/out",
            "-format", "%wx%h", "info:/dimensions"];

        const result = runMagickCliSync(args, files);
        expect(result.exitCode, String(result.stderr)).toBe(0);
        expect(String(result.stderr)).toBe("");

        const data = files.get("/out")!;
        const dimensions = files.get("/dimensions")!;
        expect(new TextDecoder().decode(dimensions)).toBe(shadow ? "7x6" : "3x2");
        const expected = shadow ? new Uint8Array(42) : new Uint8Array(6).fill(sample);
        if (shadow && preserved) {
            expected.fill(sample, 16, 19);
            expected.fill(sample, 23, 26);
        }
        expect(data).toEqual(expected);
    });
