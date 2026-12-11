import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runMagickCliSync } from "./index.js";

const input = Buffer.concat([Buffer.from("P5\n3 2\n255\n"), Buffer.from([1, 2, 3, 4, 5, 6])]);
// Verified with native ImageMagick 7.1.2: replacement images detach the input blob.

    it.each([
        { operation: [], size: "17", dimensions: "2x1" },
        { operation: ["-negate"], size: "17", dimensions: "2x1" },
        { operation: ["-flip"], size: "0", dimensions: "2x1" },
        { operation: ["-flop"], size: "0", dimensions: "2x1" },
        { operation: ["-rotate", "0"], size: "0", dimensions: "2x1" },
        { operation: ["-rotate", "90"], size: "0", dimensions: "1x2" },
        { operation: ["-rotate", "30"], size: "0", dimensions: "2x2" },
        { operation: ["-rotate", "90<"], size: "17", dimensions: "2x1" },
        { operation: ["-transpose"], size: "0", dimensions: "1x2" },
        { operation: ["-transverse"], size: "0", dimensions: "1x2" },
        { operation: ["-resize", "3x2!"], size: "0", dimensions: "2x1" },
        { operation: ["-resize", "6x4!"], size: "0", dimensions: "2x1" },
        { operation: ["-resize", "6x4>"], size: "0", dimensions: "2x1" },
        { operation: ["-sample", "3x2!"], size: "0", dimensions: "2x1" },
        { operation: ["-scale", "3x2!"], size: "0", dimensions: "2x1" },
        { operation: ["-thumbnail", "3x2!"], size: "0", dimensions: "2x1" },
        { operation: ["-crop", "3x2+0+0"], size: "0", dimensions: "2x1" },
        { operation: ["-crop", "2x2+0+0"], size: "0", dimensions: "2x2" },
        { operation: ["-thumbnail", "2x2"], size: "0", dimensions: "2x1" }
    ])(`preserves thumbnail source dimensions after $operation (sync)`, async ({ operation, size, dimensions }) => {

        const files = new Map([["frame 1.pgm", input]]);
        const args = ["frame 1.pgm", ...operation, "-thumbnail", "2x2", "-write", "out.png",
            "-format", "%[Thumb::Size]|%[Thumb::Image::Width]x%[Thumb::Image::Height]|%wx%h", "info:"];
        let stdout = "";
        {
            const result = runMagickCliSync(args, files);
            expect(result.exitCode, result.stderr).toBe(0);
            expect(result.stderr).toBe("");
            stdout = result.stdout;
        }
        expect(stdout).toBe(`${size}|3x2|${dimensions}`);
        const output = decodeImage(files.get("out.png")!);
        expect(output.properties).toMatchObject({ "Thumb::Size": size, "Thumb::Image::Width": "3", "Thumb::Image::Height": "2" });
        if (operation[0] === "-flip") expect([...output.data.filter((_, index) => index % 4 === 0)]).toEqual([3, 4]);
    });
