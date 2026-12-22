import type { RgbaImage } from "@poe-code/image-ast/portable";
import { formatSignificantMetric } from "./compare-kernel.js";

type Pixels = Pick<RgbaImage, "data"> & Partial<Pick<RgbaImage, "data16" | "evaluateSamples">>;

export function* analyzeImageSteps<Step = never>(
    image: Pick<RgbaImage, "width" | "height"> & Partial<Pixels>,
    precision = 6,
    load?: (position: number, length: number) => Generator<Step, Pixels, void>
): Generator<Step | undefined, Record<string, string>, void> {
    let mean = 0, brightness = 0;
    for (let position = 0; position < image.width * image.height * 4; position += 2048) {
        yield;
        const length = Math.min(2048, image.width * image.height * 4 - position);
        const chunk = load ? yield* load(position, length) : {
            data: image.data!.subarray(position, position + length),
            data16: image.data16?.subarray(position, position + length),
            evaluateSamples: image.evaluateSamples?.subarray(position, position + length)
        };
        const samples = chunk.evaluateSamples ?? chunk.data16 ?? chunk.data;
        const range = chunk.evaluateSamples ? 255 : chunk.data16 ? 65535 : 255;
        for (let i = 0; i < length; i += 4) {
            const r = samples[i]! / range, g = samples[i + 1]! / range, b = samples[i + 2]! / range;
            const max = Math.max(r, g, b), min = Math.min(r, g, b), sum = max + min;
            // Analyze includes transparent pixels and measures HSL, not HSV, saturation.
            const saturation = max === min ? 0 : (max - min) / (sum <= 1 ? sum : 2 - sum);
            mean += (saturation - mean) / ((position + i) / 4 + 1);
            brightness += (sum / 2 - brightness) / ((position + i) / 4 + 1);
        }
    }
    return {
        "filter:saturation.mean": formatSignificantMetric(mean * 65535, precision),
        "filter:brightness.mean": formatSignificantMetric(brightness * 65535, precision)
    };
}
