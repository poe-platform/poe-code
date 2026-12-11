import { createHash } from "node:crypto";
import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

const input = Buffer.concat([Buffer.from("P6\n12 8\n255\n"), Uint8Array.from({ length: 288 }, (_, i) => (i * 13 + 7) % 256)]);

// Native ImageMagick 7.1.2-35 Q16-HDRI, 8-bit RGBA output.

    it.each([
        { name: "default", options: [], hash: "528bf55864c1e4ae2f9b9c95256fde30722ebc3d350e1ca895e67f7433129749" },
        { name: "explicit", options: ["-background", "lime"], hash: "137ba5e81f6c313ab2eebf94922f458bfeaaa888ec0858cc4cfd3190204eadca" },
        { name: "image property", options: ["-set", "background", "lime"], hash: "137ba5e81f6c313ab2eebf94922f458bfeaaa888ec0858cc4cfd3190204eadca" },
        { name: "option property", options: ["-set", "option:background", "lime"], hash: "137ba5e81f6c313ab2eebf94922f458bfeaaa888ec0858cc4cfd3190204eadca" }
    ])(`renders polaroids with native $name background pixels (sync)`, async ({ options, hash }) => {
        const files = new Map([["/in.ppm", input]]);

        const args = ["/in.ppm", ...options, "-polaroid", "0", "-depth", "8", "rgba:-"];

        const chunks: Uint8Array[] = [];

        const result = runConvertCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const output = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : Buffer.concat(chunks);
        expect(output.length).toBe(5760);
        expect(createHash("sha256").update(output).digest("hex")).toBe(hash);
    });
