import { sha256 } from "safe-bash-checksum-engine/sha256";
import type { RgbaImage } from "@poe-code/image-ast/portable";
import { rgbToCmyk } from "./colorspace-cmyk.js";

/** ImageMagick hashes normalized channels as little-endian IEEE float32. */
export function* signatureSteps<Step = never>(
    image: Omit<RgbaImage, "data" | "data16"> & Partial<Pick<RgbaImage, "data" | "data16">>,
    load?: (position: number, length: number) => Generator<Step, Pick<RgbaImage, "data" | "data16" | "hueSamples">, void>
): Generator<Step | undefined, string, void> {
    const hash = sha256.create();
    const gray = image.space === "b-w" || image.space === "grey16";
    const channels = image.space === "cmyk" ? [0, 1, 2, 8] : gray ? [0] : [0, 1, 2];
    if (image.hasAlpha) channels.push(3);
    const packed = new Uint8Array(512 * channels.length * 4);
    const view = new DataView(packed.buffer);
    try {
        for (let position = 0; position < image.width * image.height * 4; position += 2048) {
            yield;
            const length = Math.min(2048, image.width * image.height * 4 - position);
            const chunk = load ? yield* load(position, length) : {
                data: image.data!.subarray(position, position + length),
                data16: image.data16?.subarray(position, position + length),
                hueSamples: image.hueSamples?.subarray(position, position + length)
            };
            const samples = chunk.data16 ?? chunk.data, range = chunk.data16 ? 65535 : 255;
            let offset = 0;
            for (let pixel = 0; pixel < length; pixel += 4) for (const channel of channels) {
                const value = image.space === "cmyk" && channel !== 3
                    ? (chunk.hueSamples ? chunk.hueSamples[pixel + (channel === 8 ? 3 : channel)]!
                        : rgbToCmyk(samples[pixel]! / range, samples[pixel + 1]! / range, samples[pixel + 2]! / range)[channel === 8 ? 3 : channel]!)
                    : samples[pixel + channel]! / range;
                view.setFloat32(offset, value, true);
                offset += 4;
            }
            hash.update(packed.subarray(0, offset));
        }
        return Array.from(hash.digest(), byte => byte.toString(16).padStart(2, "0")).join("");
    } finally {
        hash.destroy();
    }
}
