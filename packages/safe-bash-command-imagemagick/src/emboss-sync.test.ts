import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI reference RGBA8 pixels.

    it.each([
        { channel: undefined, expected: "ff0000000000ff0000ff00ff" },
        { channel: "Default", expected: "ff0000000000ff0000ff00ff" },
        { channel: "RGB,Sync", expected: "ff0000800000ffa000ff00f0" },
        { channel: "RGBA", expected: "ff0000558080ffaa00ff00ff" },
    ])(`sync: emboss with $channel channels`, async ({ channel, expected }) => {
        const argv = ["xc:#a2403980", "xc:#4094dfa0", "xc:#15c037f0", "+append",
            ...(channel ? ["-channel", channel] : []), "-emboss", "2x1", "+channel", "-depth", "8",
            "rgba:/out"];

        const files = new Map<string, Uint8Array>();

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const hex = Buffer.from(files.get("/out")!).toString("hex");
        expect(hex).toBe(expected);
    });
