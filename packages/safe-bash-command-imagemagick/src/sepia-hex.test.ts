import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: xc:#345caa -sepia-tone VALUE -depth 8 rgb:out.

    it.each([
        ["0x8000", "e5ce48"],
        ["+0x8000", "e5ce48"],
        ["0X8000", "e5ce48"],
        ["32768", "e5ce48"],
        ["0x4000", "ffff4e"],
        ["16384", "ffff4e"],
        ["0", "ffff59"],
        ["0xcccc", undefined],
    ] as const)(`sync: applies sepia threshold %s`, async (threshold, expected) => {

        const files = new Map<string, Uint8Array>();
        const argv = ["xc:#345caa", "-sepia-tone", threshold, "-depth", "8", "rgb:out"];

        const result = runConvertCliSync(argv, files);
        expect(result.exitCode).toBe(expected === undefined ? 1 : 0);
        if (expected === undefined) return;
        const output = files.get("out")!;
        expect(Buffer.from(output).toString("hex")).toBe(expected);
    });
