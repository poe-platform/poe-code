import { createHash } from "node:crypto";
import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

const input = Buffer.concat([Buffer.from("P6\n5 3\n255\n"), Uint8Array.from({ length: 45 }, (_, i) => (i * 13 + 7) % 256)]);

// Native ImageMagick 7.1.2-35 Q16-HDRI, 8-bit RGBA output.

    it.each([
        { name: "default", options: [], hash: "dae51d5745c4d49f942215dff334f4d13a12b78a9f2502712e331839f37ced97" },
        { name: "explicit", options: ["-background", "lime"], hash: "23c7bb4df0fcfc6634ce67a2956ae63576d2fe70029f4b9991b0b2cb974263f0" },
        { name: "image property", options: ["-set", "background", "lime"], hash: "23c7bb4df0fcfc6634ce67a2956ae63576d2fe70029f4b9991b0b2cb974263f0" },
        { name: "option property", options: ["-set", "option:background", "lime"], hash: "23c7bb4df0fcfc6634ce67a2956ae63576d2fe70029f4b9991b0b2cb974263f0" }
    ])(`renders shadows with native $name background pixels (sync)`, async ({ options, hash }) => {
        const files = new Map([["/in.ppm", input]]);

        const args = ["/in.ppm", ...options, "-shadow", "70x1+2-1", "-depth", "8", "rgba:-"];

        const chunks: Uint8Array[] = [];

        const result = runConvertCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const output = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : Buffer.concat(chunks);
        expect(output.length).toBe(252);
        expect(createHash("sha256").update(output).digest("hex")).toBe(hash);
    });
