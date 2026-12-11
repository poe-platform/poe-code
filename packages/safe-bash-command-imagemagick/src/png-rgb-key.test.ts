import { inflateSync } from "node:zlib";
import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";
import fixture from "./png-rgb-key-fixture.json" with { type: "json" };

    it.each([...fixture.cases, { name: "invalid", args: ["-resize", "invalid", "PNG24:-"] }])(`sync: RGB transparency $name`, async test => {
        const input = Buffer.from(fixture.input, "base64");
        const sentinel = new TextEncoder().encode("existing destination");
        const files = new Map<string, Uint8Array>([["/input.png", input.slice()], ["/out.png", sentinel.slice()]]);

        const argv = ["/input.png", ...test.args.slice(0, -1), test.args.at(-1)!.replace(":-", ":/out.png")];

        const result = runConvertCliSync(argv, files);

        expect(Buffer.from(files.get("/input.png")!)).toEqual(input);
        const output = files.get("/out.png")!;
        if (!("rgba16Zlib" in test)) {
            expect(result.exitCode).not.toBe(0);
            expect(output).toEqual(sentinel);
            return;
        }
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        expect([output[24], output[25]]).toEqual([test.depth, test.color]);
        const image = decodeImage(output);
        const samples = image.data16 ?? Uint16Array.from(image.data, value => value * 257);
        const actual = Buffer.alloc(samples.length * 2);
        samples.forEach((value, index) => actual.writeUInt16BE(value, index * 2));
        expect(actual).toEqual(inflateSync(Buffer.from(test.rgba16Zlib, "base64")));
    });
