import { createHash } from "node:crypto";
import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

const colors = ["ef4020", "2266ee", "17df90"];
const pixels = Buffer.from([0, 1, 1, 0, 0, 1, 2, 0, 0].map(i => colors[i]).join(""), "hex");
const input = new Uint8Array([...new TextEncoder().encode("P6\n3 3\n255\n"), ...pixels]);
const keep = new TextEncoder().encode("KEEP");

    it.each([
        { placement: "before input", args: ["-magnify", "im.ppm"], valid: false },
        { placement: "before missing input", args: ["-magnify", "missing.ppm"], valid: false },
        { placement: "after delete", args: ["im.ppm", "+delete", "-magnify", "im.ppm"], valid: false },
        { placement: "empty parentheses", args: ["im.ppm", "(", "-magnify", "im.ppm", ")"], valid: false },
        { placement: "after input", args: ["im.ppm", "-magnify"], valid: true },
    ])(`requires a current image for magnify: $placement (sync)`, async ({ args, valid }) => {
        const files = new Map([["im.ppm", input], ["out", keep]]);

        const argv = [...args, "-depth", "8", "rgb:out"];

        const result = runMagickCliSync(argv, files);
        const output = files.get("out")!;
        expect.soft(result.exitCode).toBe(valid ? 0 : 1);
        expect.soft(result.stdout).toBe("");
        if (!valid) {
            expect.soft(result.stderr).toContain("no images found for operation '-magnify'");
            expect(output).toEqual(keep);
        } else {
            expect(result.stderr).toBe("");
            // Native ImageMagick 7.1.2-35 Q16-HDRI RGB8 controls.
            expect(output.length).toBe(108);
            expect(createHash("sha256").update(output).digest("hex")).toBe("4080a94abf579579217bb84591caac4f9a93b1c0108d908944a174b6024a088a");
        }
    });
