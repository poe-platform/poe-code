import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: gray promotion precedes thresholding selected channels.
const cases = [
    { space: "Gray", channel: "R", metadata: "sRGB|srgba 4.0", rgba: "d4595980" },
    { space: "Gray", channel: "A", metadata: "sRGB|srgba 4.0", rgba: "595959ff" },
    { space: "LinearGray", channel: "R", metadata: "sRGB|srgba 4.0", rgba: "e65e5e80" },
    { space: "LinearGray", channel: "A", metadata: "sRGB|srgba 4.0", rgba: "5e5e5eff" },
    { space: "RGB", channel: "R", metadata: "RGB|rgba 4.0", rgba: "005caa80" },
    { space: "RGB", channel: "A", metadata: "RGB|rgba 4.0", rgba: "345caaff" },
];

    it.each(cases)(`sync: range-threshold on $space channel $channel matches native output`, async ({ space, channel, metadata, rgba }) => {
        const argv = ["xc:#345caa80", "-colorspace", space, "-channel", channel,
            "-range-threshold", "10,40,60,90%", "+channel", "-format", "%[colorspace]|%[channels]",
            "-write", "info:metadata", "-colorspace", "sRGB", "-depth", "8", "rgba:out"];
        const files = new Map<string, Uint8Array>();

        let stderr = "";
        const result = runMagickCliSync(argv, files);
        stderr = String(result.stderr);
        expect({ exitCode: result.exitCode, stderr }).toEqual({ exitCode: 0, stderr: "" });
        const output = files.get("out")!;
        const info = files.get("metadata")!;
        expect(Buffer.from(output).toString("hex")).toBe(rgba);
        expect(new TextDecoder().decode(info)).toBe(metadata);
    });
