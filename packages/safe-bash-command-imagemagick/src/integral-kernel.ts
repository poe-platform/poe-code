import type { RgbaImage, StoredRgbaImage } from "@poe-code/image-ast/portable";
import type { ConvolveRequest } from "./convolve-kernel.js";

/** Inclusive summed-area table, retaining HDRI sums with one previous row. */
export function* integralPixelSteps(image: Pick<RgbaImage, "width" | "height" | "space" | "hasAlpha" | "hueSamples" | "evaluateSamples"> & Partial<Pick<StoredRgbaImage, "storedHueSamples" | "storedEvaluateSamples">>, channels?: readonly boolean[]): Generator<ConvolveRequest | undefined, void, Uint8Array | undefined> {
    const { width, height } = image;
    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0 || !Number.isSafeInteger(width * height * 4) || width * 40 > 0x7fffffff)
        throw new Error("Integral image dimensions exceed resource limits");
    const cmyk = image.space === "cmyk", stride = cmyk ? 5 : 4;
    const gray = image.space === "b-w" || image.space === "grey16";
    const hue = !cmyk && (!!image.hueSamples || image.storedHueSamples !== undefined);
    const evaluate = !hue && (!!image.evaluateSamples || image.storedEvaluateSamples !== undefined);
    const previous = new Float64Array(width * stride);
    for (let y = 0; y < height; y++) {
        const left = new Float64Array(stride), aboveLeft = new Float64Array(stride);
        for (let x = 0; x < width; x += 512) {
            yield;
            const count = Math.min(512, width - x), position = (y * width + x) * 4, length = count * 4;
            const bytes = yield { kind: "read", position, length, hue, evaluate, highDepth: true };
            if (!bytes || bytes.length !== length * (hue || evaluate ? 8 : 2)) throw new Error("Truncated integral pixels");
            const samples = hue || evaluate ? new Float64Array(bytes.slice().buffer).map(value => value * (hue ? 65535 : 257))
                : Float64Array.from(new Uint16Array(bytes.slice().buffer));
            let inks: Float64Array | undefined;
            if (cmyk) {
                const bytes = yield { kind: "read", position, length, hue: true };
                if (!bytes || bytes.length !== length * 8) throw new Error("Truncated integral inks");
                inks = new Float64Array(bytes.slice().buffer);
            }
            for (let pixel = 0; pixel < count; pixel++) {
                const offset = pixel * 4;
                for (let channel = 0; channel < stride; channel++) {
                    if (gray && (channel === 1 || channel === 2)) continue;
                    // Native RGBA integral copies alpha; CMYK has an updatable fifth alpha channel.
                    if (channel === 3 && (!cmyk || !image.hasAlpha) || channels && !channels[channel]) continue;
                    const ink = inks && channel !== 3 ? channel === 4 ? 3 : channel : undefined;
                    const source = ink === undefined ? samples[offset + channel]! : inks![offset + ink]! * 65535;
                    const index = (x + pixel) * stride + channel, above = previous[index]!;
                    // Q16-HDRI keeps each cache sample as a float, without export clamping.
                    const sum = Math.fround(source + left[channel]! + above - aboveLeft[channel]!);
                    aboveLeft[channel] = above;
                    previous[index] = left[channel] = sum;
                    if (ink === undefined) samples[offset + channel] = sum;
                    else inks![offset + ink] = sum / 65535;
                    if (gray && channel === 0) samples[offset + 1] = samples[offset + 2] = sum;
                }
            }
            if (inks) {
                for (let offset = 0; offset < length; offset += 4) for (let channel = 0; channel < 3; channel++)
                    samples[offset + channel] = (1 - inks[offset + channel]!) * (1 - inks[offset + 3]!) * 65535;
                yield { kind: "write", position, hue: true, data: new Uint8Array(inks.buffer) };
            }
            yield { kind: "write", position, highDepth: true, data: new Uint8Array(Uint16Array.from(samples, value => Math.max(0, Math.min(65535, Math.round(value)))).buffer) };
            yield { kind: "write", position, evaluate: true, data: new Uint8Array(samples.map(value => value / 257).buffer) };
            if (hue) yield { kind: "write", position, hue: true, data: new Uint8Array(samples.map(value => value / 65535).buffer) };
        }
    }
}
