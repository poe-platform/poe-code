import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast/portable";

import { runMagickCliSync } from "./index.js";
import fixtures from "./miff-lzma-fixtures.json" with { type: "json" };

// ImageMagick 7.1.2-35 Q16-HDRI: -size 4x2 -depth <8|16> -endian MSB
// rgba:<samples> -depth <8|16> -compress <None|LZMA> miff:-.
const high = "010104018001ffff".repeat(3) + "0000fffe02bc7530" + "11121edd535ed903".repeat(4);
const flopped = "0000fffe02bc7530" + "010104018001ffff".repeat(3) + "11121edd535ed903".repeat(4);
const low = "1234abcdff0080ff1234abcd55660080".repeat(2);

for (const compression of ["None", "LZMA"] as const) {
    it.each([
        [16, [], "PNG64", high],
        [16, ["-flop"], "PNG64", flopped],
        [8, ["-depth", "8"], "rgba", low]
    ] as [8 | 16, string[], string, string][])(`sync reads ${compression} %i-bit MIFF %j`, async (depth, options, coder, expected) => {

        const files = new Map<string, Uint8Array>([["in.miff", Buffer.from(fixtures[`${compression}${depth}`], "base64")], ["out.bin", Buffer.from("KEEP")]]);

        const args = ["in.miff", ...options, `${coder}:out.bin`];

        const result = runMagickCliSync(args, files);
        expect({ ...result, stderr: result.stderr }).toMatchObject({ exitCode: 0, stderr: "" });
        const output = files.get("out.bin")!;
        const expectedBytes = Buffer.from(expected, "hex");
        if (coder === "PNG64") expect([...decodeImage(output).data16!]).toEqual(Array.from({ length: expectedBytes.length / 2 }, (_, i) => expectedBytes.readUInt16BE(i * 2)));
        else expect(Buffer.from(output)).toEqual(expectedBytes);
    });
}

it.each(["truncated", "corrupt"])(`sync preserves the destination for %s LZMA input`, async damage => {
    const input = Buffer.from(fixtures.LZMA16, "base64");
    if (damage === "corrupt") { const offset = input.indexOf(Buffer.from([0xfd, 0x37, 0x7a, 0x58])) + 40; input[offset] = input[offset]! ^ 255; }
    const bytes = damage === "truncated" ? input.subarray(0, -1) : input;

    const files = new Map<string, Uint8Array>([["in.miff", bytes], ["out.png", Buffer.from("KEEP")]]);

    const args = ["in.miff", "PNG64:out.png"];
    const result = runMagickCliSync(args, files);
    expect(result.exitCode).toBe(1);
    expect(Buffer.from(files.get("out.png")!).toString()).toBe("KEEP");
});
