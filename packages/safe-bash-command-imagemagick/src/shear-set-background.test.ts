import { createHash } from "node:crypto";
import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

const input = Buffer.concat([Buffer.from("P6\n8 6\n255\n"), Uint8Array.from({ length: 144 }, (_, i) => i)]);

// Native ImageMagick 7.1.2-35 Q16-HDRI, 16-bit big-endian RGBA output.

    it.each([
        { name: "default", options: [], hash: "286cfc047dfc2e8430ccb65225e1ebc953aee0f3f32094e1b64bb5b1b2dd7e0f" },
        { name: "explicit", options: ["-background", "lime"], hash: "5931cb8ee56474c9e0f66286600773d0b3f355b883742d2d7b68a9d3560db3b5" },
        { name: "image property", options: ["-set", "background", "lime"], hash: "5931cb8ee56474c9e0f66286600773d0b3f355b883742d2d7b68a9d3560db3b5" },
        { name: "option property", options: ["-set", "option:background", "lime"], hash: "5931cb8ee56474c9e0f66286600773d0b3f355b883742d2d7b68a9d3560db3b5" }
    ])(`shears with native $name background pixels (sync)`, async ({ options, hash }) => {
        const files = new Map([["/in.ppm", input]]);

        const args = ["/in.ppm", ...options, "-shear", "18x-7", "-depth", "16", "-endian", "MSB", "rgba:-"];

        const chunks: Uint8Array[] = [];

        const result = runConvertCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const output = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : Buffer.concat(chunks);
        expect(output.length).toBe(560);
        expect(createHash("sha256").update(output).digest("hex")).toBe(hash);
    });
