import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

    // ImageMagick 7.1.2-35 Q16-HDRI reference bytes, including alpha.
    it.each([
        { space: "Gray", channel: "R", geometry: "3x1", expected: "ffffff40000000a0ffffffee" },
        { space: "Gray", channel: "R", geometry: "1x1", expected: "00000040000000a0000000ee" },
        { space: "Gray", channel: "", geometry: "3x1", expected: "ffffff00000000ffffffffff" },
        { space: "sRGB", channel: "R", geometry: "3x1", expected: "00709040ff4020a0ff70a0ee" },
    ])(`sync: local threshold $geometry in $space with channel '$channel'`, async ({ space, channel, geometry, expected }) => {
        const files = new Map([["/out", new TextEncoder().encode("KEEP")]]);

        const argv = ["xc:#20709040", "xc:#804020a0", "xc:#a070a0ee", "+append", "-colorspace", space,
            ...(channel ? ["-channel", channel] : []), "-lat", geometry, "+channel", "-colorspace", "sRGB", "-depth", "8", "rgba:/out"];

        let stderr = "";
        const result = runConvertCliSync(argv, files);
        if (typeof result.stderr === "string") stderr = result.stderr;
        expect(result.exitCode, stderr).toBe(0);
        expect(stderr).toBe("");
        const output = files.get("/out")!;
        expect(Buffer.from(output).toString("hex")).toBe(expected);
    });
