import { expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { runMagickCliSync } from "./index.js";

    it.each(["-recolor", "-color-matrix"])(`sync: handles %s without silently replacing output`, async option => {
        const input = await sharp(Uint8Array.from([200, 21, 62, 128, 15, 99, 51, 255, 0, 0, 0, 200]),
            { raw: { width: 3, height: 1, channels: 4 } }).png().toBuffer();
        const original = new TextEncoder().encode("KEEP");
        const files = new Map([["/in.png", input], ["/out.png", original]]);

        const argv = ["/in.png", option, "0,0,1 1,0,0 0,1,0", "PNG32:/out.png"];
        let exitCode: number, stdout = "", stderr = "";
        {
            ({ exitCode, stdout, stderr } = runMagickCliSync(argv, files));
        }
        const output = files.get("/out.png")!;
        expect(stdout).toBe("");
        if (option === "-recolor") {
            expect(exitCode).toBe(1);
            expect(stderr).toContain('option has been replaced \'-recolor\', use "-color-matrix"');
            expect(output).toEqual(original);
        } else {
            expect(exitCode).toBe(0);
            expect(stderr).toBe("");
            expect([...decodeImage(output).data]).toEqual([62, 200, 21, 128, 51, 15, 99, 255, 0, 0, 0, 200]);
        }
    });
