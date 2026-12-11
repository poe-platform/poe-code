import { expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI, PNG32 decoded as RGBA8.

    it.each([
        { vibrance: "50%", before: [], after: [], rgba: "ff0083ff00ebc0ffc8007cff006964ff" },
        { vibrance: "10%", before: [], after: [], rgba: "c0703aff929479ff193153ff0a2131ff" },
        { vibrance: "50", before: [], after: [], rgba: "b9743aff949379ff173153ff0b2031ff" },
        { vibrance: undefined, before: [], after: [], rgba: "b9743aff949379ff173153ff0b2031ff" },
        { vibrance: "10%", before: ["+define", "white-balance:vibrance"], after: [], rgba: "b9743aff949379ff173153ff0b2031ff" },
        { vibrance: "10%", before: [], after: ["-define", "white-balance:vibrance=50%"], rgba: "c0703aff929479ff193153ff0a2131ff" }
    ])(`honors white-balance vibrance $vibrance via sync`, async ({ vibrance, before, after, rgba }) => {
        const bytes = await sharp(Buffer.from("c07030a09070203050102030", "hex"), {
            raw: { width: 4, height: 1, channels: 3 }
        }).png().toBuffer();
        const files = new Map([["input.png", bytes]]);

        const args = ["input.png", ...(vibrance === undefined ? [] : ["-define", `white-balance:vibrance=${vibrance}`]), ...before, "-white-balance", ...after, "PNG32:output.png"];

        const result = runConvertCliSync(args, files);
        expect({ ...result }).toEqual({ exitCode: 0, stdout: "", stderr: "" });
        const output = decodeImage(files.get("output.png")!);
        expect(Buffer.from(output.data).toString("hex")).toBe(rgba);
    });
