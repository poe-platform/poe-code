import { createHash } from "node:crypto";
import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

const colors = ["ef4020", "2266ee", "17df90"];
const input = Buffer.concat([
    Buffer.from("P6\n3 3\n255\n"),
    Buffer.from([0, 1, 1, 0, 0, 1, 2, 0, 0].map(index => colors[index]).join(""), "hex"),
]);

// ImageMagick 7.1.2-35 Q16-HDRI references for the 3x3 PPM reproduction.

    it.each([
        { options: ["-background", "red", "-virtual-pixel", "background"], hash: "a6e87d682d819e730674b5068e142c8332ebc7d7421b5ae9ae532dce66a54d03" },
        { options: ["-virtual-pixel", "tile"], hash: "48d1235dbcd850a998674962f44e9a17929309ad996fd8d1dac03c0e0e3ea7e6" },
        { options: [], hash: "4080a94abf579579217bb84591caac4f9a93b1c0108d908944a174b6024a088a" },
        { options: ["-virtual-pixel", "mirror"], hash: "4080a94abf579579217bb84591caac4f9a93b1c0108d908944a174b6024a088a" },
    ])(`magnify uses native virtual pixels for $options (sync)`, async ({ options, hash }) => {
        const files = new Map<string, Uint8Array>([["/im.ppm", input], ["/out", Buffer.from("KEEP")]]);

        const args = ["/im.ppm", ...options, "-magnify", "-depth", "8", "rgb:/out"];

        const result = runConvertCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stdout).toBe("");
        expect(result.stderr).toBe("");
        const output = files.get("/out")!;
        expect(output).toHaveLength(108);
        expect(createHash("sha256").update(output).digest("hex")).toBe(hash);
    });
