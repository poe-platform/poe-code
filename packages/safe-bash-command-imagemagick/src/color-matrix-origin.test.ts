import { expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { runMagickCliSync } from "./index.js";

    it.each([
        { origin: "+3+2", valid: false },
        { origin: "+2+3", valid: false },
        { origin: "-1+1", valid: false },
        { origin: "+1-1", valid: false },
        { origin: "+9+9", valid: false },
        { origin: "+0+0", valid: true },
        { origin: "+2+2", valid: true },
        { origin: "", valid: true },
    ])(`validates color-matrix origin $origin before replacing output (sync)`, async ({ origin, valid }) => {
        const input = await sharp(new Uint8Array([32, 95, 163, 128, 200, 72, 13, 225]), { raw: { width: 2, height: 1, channels: 4 } }).png().toBuffer();
        const destination = new TextEncoder().encode("KEEP");
        const files = new Map([["/in.png", input], ["/out.png", destination]]);

        const argv = ["/in.png", "-color-matrix", `3x3${origin}:0,1,0,0,0,1,1,0,0`, "PNG32:/out.png"];

        const result = runMagickCliSync(argv, files);
        const output = files.get("/out.png")!;
        if (valid) {
            expect(result.exitCode).toBe(0);
            expect(result.stderr).toBe("");
            expect([...decodeImage(output).data]).toEqual([95, 163, 32, 128, 72, 13, 200, 225]);
        } else {
            expect(result.exitCode).toBe(1);
            expect(result.stderr).toContain("Invalid color matrix");
            expect(output).toEqual(destination);
        }
    });
