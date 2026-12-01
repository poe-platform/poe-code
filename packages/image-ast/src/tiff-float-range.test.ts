import { expect, it } from "vitest";
import { decodeTiffImage } from "./codecs/netpbm.js";
import { decodeTiffToStorage } from "./codecs/tiff-input-storage.js";

function fixture(bits: number, little: boolean) {
    const tags = [[256, 4, 4], [257, 4, 1], [258, 3, bits], [259, 3, 1], [262, 3, 1], [273, 4, 134], [277, 3, 1], [278, 4, 1], [279, 4, bits / 2], [339, 3, 3]];
    const bytes = new Uint8Array(134 + bits / 2), view = new DataView(bytes.buffer);
    bytes.set(little ? [73, 73, 42, 0] : [77, 77, 0, 42]); view.setUint32(4, 8, little); view.setUint16(8, tags.length, little);
    tags.forEach(([tag, type, value], i) => { const at = 10 + i * 12; view.setUint16(at, tag!, little); view.setUint16(at + 2, type!, little); view.setUint32(at + 4, 1, little); if (type === 3) view.setUint16(at + 8, value!, little); else view.setUint32(at + 8, value!, little); });
    [-0.5, 0.25, 74, 255].forEach((value, i) => { const at = 134 + i * bits / 8; if (bits === 16) view.setUint16(at, [0xb800, 0x3400, 0x54a0, 0x5bf8][i]!, little); else if (bits === 32) view.setFloat32(at, value, little); else view.setFloat64(at, value, little); });
    return bytes;
}

for (const bits of [16, 32, 64]) for (const little of [false, true]) it(`retains ${bits}-bit TIFF range in both decoders (${little})`, async () => {
    const bytes = fixture(bits, little), image = decodeTiffImage(bytes);
    const expected = Float64Array.from([-0.5, 0.25, 74, 255].flatMap(value => [value * 255, value * 255, value * 255, 255]));
    expect(image.depth).toBe(bits === 64 ? "double" : "float");
    expect(image.evaluateSamples).toEqual(expected);
    expect(image.properties?.["quantum:format"]).toBe("floating-point");
    const memory = new Uint8Array(4096); let end = 0;
    const stored = await decodeTiffToStorage({ size: bytes.length, async read(at, length) { return bytes.slice(at, at + length); } }, {
        allocate(length) { const at = end; end += length; return at; },
        async read(at, length) { return memory.slice(at, at + length); },
        async write(at, data) { memory.set(data, at); }
    }, new AbortController().signal);
    expect(stored.depth).toBe(bits === 64 ? "double" : "float");
    expect(stored.storedEvaluateSamples).toBeDefined();
    expect(new Float64Array(memory.slice(stored.storedEvaluateSamples!, stored.storedEvaluateSamples! + expected.byteLength).buffer)).toEqual(expected);
    expect(stored.properties?.["quantum:format"]).toBe("floating-point");
});
