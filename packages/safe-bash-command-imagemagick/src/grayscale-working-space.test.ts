import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runMagickCliSync } from "./index.js";
import fixture from "./grayscale-working-space-fixtures.json" with { type: "json" };

// ImageMagick 7.1.2-35 Q16-HDRI: png:- -colorspace <space> -grayscale <method> PNG32:-.
// Decode the written PNG as RGBA8 so encoder colorspace handling is covered too.
const cases = [
    ...fixture.cases.map(({ space, method, gray }) => ({
        space, method, input: fixture.input,
        rgba: gray.flatMap((value, i) => [value, value, value, [128, 30, 0, 255, 80][i]!])
    })),
    ...fixture.original.cases.map(({ space, method, rgba }) => ({
        space, method, input: fixture.original.input, rgba: [...Buffer.from(rgba, "base64")]
    }))
];

    it.each(cases)(`sync: computes $method from $space samples`, async ({ space, method, input: encoded, rgba }) => {
        const input = Buffer.from(encoded, "base64");
        const files = new Map([["in.png", input]]);

        const argv = ["in.png", "-colorspace", space, "-grayscale", method, "PNG32:out.png"];

        const stderr = "";
        const result = runMagickCliSync(argv, files);
        expect(result.exitCode, stderr).toBe(0);
        expect(stderr).toBe("");
        const output = files.get("out.png")!;
        expect([...decodeImage(output).data]).toEqual(rgba);
    });
