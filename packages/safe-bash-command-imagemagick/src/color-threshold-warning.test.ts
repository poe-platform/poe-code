import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI stops parsing at the first unknown endpoint.

    it.each([
        { color: "red", range: "red-red", settings: [], pixel: 255, warning: false },
        { color: "red", range: "red-foo", settings: [], pixel: 0, warning: true },
        { color: "red", range: "foo-red", settings: [], pixel: 0, warning: true },
        { color: "black", range: "foo-bar", settings: [], pixel: 255, warning: true },
        { color: "black", range: "black-foo", settings: [], pixel: 255, warning: true },
        { color: "black", range: "red-foo", settings: [], pixel: 0, warning: true },
        { color: "red", range: "red-foo", settings: ["-quiet"], pixel: 0, warning: false },
        { color: "red", range: "red-foo", settings: ["-regard-warnings"], pixel: 0, warning: true },
    ])(`sync: xc:$color -color-threshold $range $settings`, async ({ color, range, settings, pixel, warning }) => {
        const argv = [`xc:${color}`, ...settings, "-color-threshold", range, "-depth", "8", "gray:-"];

        const stdout: number[] = [];
        let stderr = "";
        const result = runMagickCliSync(argv, new Map());
        if ("stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array) stdout.push(...result.stdoutBytes);
        if (typeof result.stderr === "string") stderr = result.stderr;
        expect(result.exitCode, stderr).toBe(0);
        expect(stdout).toEqual([pixel]);
        expect(stderr).toBe(warning ? "magick: unrecognized color `foo'\n" : "");
    });
