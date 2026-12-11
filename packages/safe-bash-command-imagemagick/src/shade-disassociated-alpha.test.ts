import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI reference bytes after reactivating alpha.

    it.each([
        { alpha: "disassociate", channel: "A", shade: true, expected: "5580aa00" },
        { alpha: "disassociate", channel: "R", shade: true, expected: "b480aa00" },
        { alpha: "disassociate", channel: "A", shade: false, expected: "5580aa60" },
        { alpha: "deactivate", channel: "A", shade: true, expected: "20304060" },
    ])(`sync: $alpha alpha, channel $channel, shade=$shade`, async ({ alpha, channel, shade, expected }) => {
        const args = ["xc:#20304060", "-alpha", alpha, "-channel", channel,
            ...(shade ? ["-shade", "0x45"] : []), "+channel", "-alpha", "activate", "-depth", "8",
            "rgba:/out"];
        const files = new Map<string, Uint8Array>();

        const result = runMagickCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        expect(Buffer.from(files.get("/out")!).toString("hex")).toBe(expected);
    });
