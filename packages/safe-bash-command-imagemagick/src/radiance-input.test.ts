import { expect, it } from "vitest";

import { decodeImage } from "@poe-code/image-ast/portable";
import { runConvertCliSync } from "./index.js";

// ImageMagick-generated RGBE: 8x2, RGB pixel i = [(i*17)%256,(10+i*31)%256,(40+i*47)%256].
const fixture = "Iz9SQURJQU5DRQpHQU1NQT0xClBSSU1BUklFUz0wIDAgMCAwIDAgMCAwIDAKRk9STUFUPTMyLWJpdF9ybGVfcmdiZQoKLVkgMiArWCA4CgICAAgIAAsQEA4uIi8IGC1CRT3AjcQIrcP07MYDDSoIe31+f4B/gIACAgAICH5RZv6audqACAADDTo1VoBaCLOf/Q0bQn1oCH+AgH+AgICB";

    for (const axis of ["+Y", "-Y"]) it(`decodes native Radiance RGBE colors (sync, ${axis})`, async () => {
        const bytes = new Uint8Array(Buffer.from(fixture, "base64"));
        bytes[new TextDecoder().decode(bytes).indexOf("-Y 2")] = axis.charCodeAt(0);
        const files = new Map([["/in.hdr", bytes]]);

        const args = ["/in.hdr", "/out.png"];
        const result = runConvertCliSync(args, files);
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        const image = decodeImage(files.get("/out.png")!);
        expect([image.width, image.height]).toEqual([8, 2]);
        const expected = Buffer.from("000000c00568016005a01860040010803d000800228076000e003d00c5ff17006000018022008cff0d002f00c3ff2a003f0000005980510003009eff66000d00fcff7f001d00068099ff35001b00b8ff56004200d9ff80007d00ffffb3ffcfff", "hex");
        const rgb = Array.from(image.data16!).filter((_, i) => i % 4 !== 3);
        expect(rgb).toEqual(Array.from({ length: 48 }, (_, i) => expected.readUInt16BE(i * 2)));
        // Pillow's RGB8 preview takes the high byte of native ImageMagick's 16-bit PNG.
        expect(Array.from(image.data16!.slice(0, 12), value => value >>> 8)).toEqual([0, 0, 5, 255, 1, 5, 24, 255, 4, 16, 61, 255]);
    });

    it(`preserves HDR values and rejects truncated flat pixels (sync)`, async () => {
        const header = new TextEncoder().encode("#?RGBE\nFORMAT=32-bit_rle_rgbe\n\n-Y 1 +X 2\n");
        const bytes = new Uint8Array([...header, 128, 0, 0, 129, 0, 0, 128, 130]);
        const files = new Map([["/in.hdr", bytes]]);

        const run = () => runConvertCliSync(["/in.hdr", "/out.pfm"], files);
        expect(await run()).toMatchObject({ exitCode: 0, stderr: "" });
        const image = decodeImage(files.get("/out.pfm")!);
        expect(Array.from(image.dataFloat!)).toEqual([1, 0, 0, 1, 0, 0, 2, 1]);
        const invalid = new Uint8Array([...header, 1, 1, 1, 2]);
        files.set("/in.hdr", invalid);
        expect(await run()).toMatchObject({ exitCode: 1, stderr: expect.stringContaining("Truncated Radiance raster") });
    });

    it(`reads flat triplets literally and preserves output on truncated input (sync)`, async () => {
        // Native ImageMagick 7.1.2-35 Q16-HDRI treats 01 01 01 02 as a dark pixel.
        const bytes = new Uint8Array([...new TextEncoder().encode("#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y 2 +X 3\n"),
            128, 0, 0, 129, 1, 1, 1, 2, 0, 0, 128, 130, 128, 128, 0, 127, 0, 128, 128, 127, 128, 0, 128, 127]);
        const files = new Map([["/in.hdr", bytes]]);

        const args = ["/in.hdr", "PNG32:/out.png"];
        const run = () => runConvertCliSync(args, files);
        expect(await run()).toMatchObject({ exitCode: 0, stderr: "" });
        const output = files.get("/out.png")!;
        const image = decodeImage(output);
        expect([image.width, image.height]).toEqual([3, 2]);
        expect(Array.from(image.data)).toEqual([255, 0, 0, 255, 0, 0, 0, 255, 0, 0, 255, 255, 64, 64, 0, 255, 0, 64, 64, 255, 64, 0, 64, 255]);

        const truncated = new Uint8Array([...new TextEncoder().encode("#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y 1 +X 6\n"), 128, 0, 0, 129, 1, 1, 1, 5]);
        files.set("/in.hdr", truncated);
        expect(await run()).toMatchObject({ exitCode: 1, stderr: expect.stringContaining("Truncated Radiance raster") });
        expect(files.get("/out.png")).toEqual(output);
    });

    for (const axis of ["+Y", "-Y"]) {
        for (const autoOrient of [false, true]) {
            it(`preserves native HDR scanline order (sync, ${axis}, auto-orient=${autoOrient})`, async () => {
                // Native ImageMagick preserves these rows for either Y sign, with Undefined orientation.
                const header = new TextEncoder().encode(`#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n${axis} 2 +X 3\n`);
                const bytes = new Uint8Array([...header,
                    128, 0, 0, 129, 0, 128, 0, 128, 0, 0, 128, 130,
                    128, 128, 0, 127, 0, 128, 128, 127, 128, 0, 128, 127]);
                const files = new Map([["/in.hdr", bytes]]);

                const args = ["/in.hdr", ...(autoOrient ? ["-auto-orient"] : []), "PNG32:/out.png"];
                const result = runConvertCliSync(args, files);
                expect(result).toMatchObject({ exitCode: 0, stderr: "" });
                const image = decodeImage(files.get("/out.png")!);
                expect([image.width, image.height]).toEqual([3, 2]);
                expect(Buffer.from(image.data).toString("hex")).toBe("ff0000ff008000ff0000ffff404000ff004040ff400040ff");
            });
        }
    }

// Same sample bytes in both formats; XYZ must be transformed before PNG encoding.

    for (const [format, expected] of [
        ["xyze", [255, 0, 255, 255, 0, 255, 213, 255, 0, 255, 255, 255]],
        ["rgbe", [255, 0, 0, 255, 0, 128, 0, 255, 0, 0, 255, 255]],
    ] as const) it(`converts Radiance ${format} channels to PNG32 (sync)`, async () => {
        const header = new TextEncoder().encode(`#?RADIANCE\nFORMAT=32-bit_rle_${format}\n\n-Y 2 +X 3\n`);
        const bytes = new Uint8Array([...header, 128, 0, 0, 129, 0, 128, 0, 128, 0, 0, 128, 130, 128, 128, 0, 127, 0, 128, 128, 127, 128, 0, 128, 127]);
        const files = new Map([["/in.hdr", bytes]]);

        const args = ["/in.hdr", "PNG32:/out.png"];

        const result = runConvertCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const image = decodeImage(files.get("/out.png")!);
        expect([image.width, image.height]).toEqual([3, 2]);
        expect(Array.from(image.data.slice(0, 12))).toEqual(expected);
    });
