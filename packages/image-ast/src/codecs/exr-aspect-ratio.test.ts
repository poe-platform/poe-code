import { expect, it } from "vitest";
import { encodeExrImage } from "./exr-output.js";
import { exrHeader, readExrHeader } from "./exr.js";

function fixture() {
    return Buffer.from(encodeExrImage({ width: 4, height: 2, data: new Uint8Array(32),
        hasAlpha: false, channels: 3, format: "raw", depth: "uchar", space: "srgb", density: 72 }));
}

it.each([1, 1.5, 0.75])("retains pixelAspectRatio %s in the existing header scan", ratio => {
    const bytes = fixture();
    const attribute = bytes.indexOf("pixelAspectRatio\0float\0");
    bytes.writeFloatLE(ratio, attribute + 27);
    const header = readExrHeader(bytes);
    expect(header.pixelAspectRatio).toBe(ratio);
    const steps = exrHeader(bytes.length);
    let step = steps.next();
    while (!step.done) {
        expect(step.value.position + step.value.length).toBeLessThanOrEqual(header.offset);
        step = steps.next(bytes.subarray(step.value.position, step.value.position + step.value.length));
    }
    expect(step.value.pixelAspectRatio).toBe(ratio);
});

it("rejects a pixelAspectRatio attribute with the wrong type", () => {
    const bytes = fixture();
    bytes.write("other", bytes.indexOf("pixelAspectRatio\0float\0") + 17);
    expect(() => readExrHeader(bytes)).toThrow("Invalid EXR pixel aspect ratio");
});
