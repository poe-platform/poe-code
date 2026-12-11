import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI reference bytes after reactivating stored alpha.

    it.each([
        ["discrete", "A", "32406070"],
        ["deactivate", "A", "32406080"],
        ["on", "A", "32406070"],
        ["off", "A", "32406000"],
        ["discrete", "RGB", "22305080"],
        ["discrete", "Default", "22305070"],
    ])(`sync: despeckle with alpha %s and channel %s`, async (alpha, channel, expected) => {
        const args = ["xc:#32406080", "-alpha", alpha, "-channel", channel,
            "-despeckle", "+channel", "-alpha", "activate", "-depth", "8", "rgba:/out"];
        const files = new Map<string, Uint8Array>();

        let stderr = "";
        const result = runMagickCliSync(args, files);
        stderr = String(result.stderr);
        expect({ exitCode: result.exitCode, stderr }).toEqual({ exitCode: 0, stderr: "" });
        const output = files.get("/out")!;
        expect(Buffer.from(output).toString("hex")).toBe(expected);
    });
