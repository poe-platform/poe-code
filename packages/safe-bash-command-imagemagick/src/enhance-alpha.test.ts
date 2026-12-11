import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI reference bytes after reactivating alpha.

    it.each([
        { alpha: "discrete", enhance: true, expected: "34567881" },
        { alpha: "deactivate", enhance: true, expected: "34567881" },
        { alpha: "disassociate", enhance: true, expected: "68abef00" },
        { alpha: "off", enhance: true, expected: "34567800" },
        { alpha: "activate", enhance: true, expected: "34567881" },
        { alpha: "activate", enhance: false, expected: "34567880" },
    ])(`sync: alpha $alpha with enhance=$enhance`, async ({ alpha, enhance, expected }) => {
        const args = ["xc:#34567880", "-alpha", alpha, ...(enhance ? ["-enhance"] : []),
            "-alpha", "activate", "-depth", "8", "rgba:/out"];
        const files = new Map<string, Uint8Array>();

        let stderr = "";
        const result = runMagickCliSync(args, files);
        stderr = String(result.stderr);
        expect({ exitCode: result.exitCode, stderr }).toEqual({ exitCode: 0, stderr: "" });
        const output = files.get("/out")!;
        expect(Buffer.from(output).toString("hex")).toBe(expected);
    });
