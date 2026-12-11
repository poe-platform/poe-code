import { createHash } from "node:crypto";
import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

    it.each([
        ["%n", "21e091e267e2b4b23883716e126bf6de4f555449c45b11d5ccb9cad31c3faaba"],
        ["%[fx:n]", "21e091e267e2b4b23883716e126bf6de4f555449c45b11d5ccb9cad31c3faaba"],
        ["2", "21e091e267e2b4b23883716e126bf6de4f555449c45b11d5ccb9cad31c3faaba"],
        ["1", "476030178dcacd8c56c219f32e0a51180983b832ed6e2a9e76d1bb17191e1ac3"]
    ])(`matches native vignette frame-count inset %s (sync)`, async (inset, hash) => {

        const files = new Map([["/out", new TextEncoder().encode("KEEP")]]);

        const args = ["-size", "6x4", "xc:#3876b4", "xc:#3876b4", "-background", "#d29153", "-vignette", `0x1+${inset}+1`, "+append", "-depth", "8", "rgba:/out"];

        const result = runMagickCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const bytes = files.get("/out")!;
        // Native ImageMagick 7.1.2-35 Q16-HDRI, raw RGBA8 destination bytes.
        expect(createHash("sha256").update(bytes).digest("hex")).toBe(hash);
    });
