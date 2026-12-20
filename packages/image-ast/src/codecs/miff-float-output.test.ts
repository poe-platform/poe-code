import { expect, it } from "vitest";
import { encodeImage } from "./index.js";
import { encodeStoredImage } from "../image-encode.js";
import { decodeMiffImage } from "./miff-input.js";

for (const compression of ["none", "zip", "bzip", "rle"] as const)
it(`writes 16-bit floating-point MIFF with ${compression} compression`, async () => {
    const data = Uint8Array.of(18, 52, 86, 128);
    const dataFloat = Float32Array.of(18 / 255, 52 / 255, 86 / 255, 0.5);
    const image = { width: 1, height: 1, data, dataFloat, format: "miff" as const, depth: "float" as const, space: "srgb" as const, channels: 4 as const, hasAlpha: true, density: 72 };
    const options = { format: "miff" as const, miffDepth: 16 as const, miffFloatingPoint: true, miffCompression: compression };
    const encoded = encodeImage(image, options).data;
    expect(Buffer.from(encoded).includes(Buffer.from("quantum:format=floating-point\n"))).toBe(true);
    expect([...decodeMiffImage(encoded).data16!]).toEqual([4628, 13368, 22096, 32768]);
    if (compression === "none" || compression === "rle") expect(Buffer.from(encoded).subarray(-8).toString("hex")).toBe("2c85328735653800");
    const backing = Buffer.concat([data, new Uint8Array(dataFloat.buffer)]);
    const storage = { allocate() { throw new Error("unexpected allocation"); }, async write() { throw new Error("unexpected write"); }, async read(position: number, size: number) { return backing.subarray(position, position + size); } };
    const chunks: Uint8Array[] = [];
    for await (const chunk of encodeStoredImage({ ...image, position: 0, storedDataFloat: { position: 4, length: 4 } }, storage, new AbortController().signal, options)) chunks.push(chunk);
    expect(Buffer.concat(chunks)).toEqual(Buffer.from(encoded));
});
