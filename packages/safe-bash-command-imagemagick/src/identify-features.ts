import type { RgbaImage, StoredRgbaImage, ImageByteStorage } from "@poe-code/image-ast/portable";
import { yieldTurn } from "safe-bash-contracts/yield";
import { rgbToCmyk } from "./colorspace-cmyk.js";
import { formatSignificantMetric } from "./compare-kernel.js";

type Pixels = { data: Uint8Array; data16?: Uint16Array | undefined; evaluateSamples?: Float64Array | undefined; hueSamples?: Float64Array | undefined };
type Read = { position: number; length: number };

export function parseFeatureDistance(raw: string): number {
    const distance = Number(raw);
    if (!raw.trim() || !Number.isSafeInteger(distance) || distance <= 0)
        throw new Error(`invalid distance for '-features': '${raw}'`);
    return distance;
}

const labels = ["Angular Second Moment", "Contrast", "Correlation", "Sum of Squares Variance", "Inverse Difference Moment",
    "Sum Average", "Sum Variance", "Sum Entropy", "Entropy", "Difference Variance", "Difference Entropy",
    "Information Measure of Correlation 1", "Information Measure of Correlation 2", "Maximum Correlation Coefficient"];

// ImageMagick 7.1.2 uses edge neighbors even at the image boundary, but normalizes
// by interior pairs. Preserve that convention, its rank-based gray levels, and
// its unimplemented maximum correlation (NaN), without a dense quadratic matrix.
export function* identifyFeaturesSteps(image: Pick<RgbaImage, "width" | "height" | "space" | "hasAlpha">, distance: number, precision = 6): Generator<Read | undefined, string, Pixels | undefined> {
    const { width, height } = image;
    if (!Number.isSafeInteger(width * height * 8) || width < 1 || height < 1 || !Number.isInteger(width) || !Number.isInteger(height))
        throw new Error("feature dimensions exceed resource limits");
    if (!Number.isSafeInteger(distance) || distance <= 0) throw new Error("invalid feature distance");
    if (distance >= width || distance >= height) return "";
    const gray = image.space === "b-w" || image.space === "grey16";
    const names = image.space === "cmyk" ? ["Cyan", "Magenta", "Yellow", "Black"] : gray ? ["Gray"] : ["Red", "Green", "Blue"];
    const channels = image.space === "cmyk" ? [0, 1, 2, 8] : gray ? [0] : [0, 1, 2];
    if (image.hasAlpha) { names.push("Alpha"); channels.push(3); }
    const quantum = (pixels: Pixels, offset: number, channel: number): number => {
        const samples = pixels.evaluateSamples ?? pixels.data16 ?? pixels.data, range = pixels.evaluateSamples ? 255 : pixels.data16 ? 65535 : 255;
        const value = image.space === "cmyk" && channel !== 3
            ? (pixels.hueSamples ? pixels.hueSamples[offset + (channel === 8 ? 3 : channel)]!
                : rgbToCmyk(samples[offset]! / range, samples[offset + 1]! / range, samples[offset + 2]! / range)[channel === 8 ? 3 : channel]!) * 65535
            : samples[offset + channel]! * 65535 / range;
        return Math.max(0, Math.min(65535, Math.round(value)));
    };
    // At most five linear Q16 rank tables; pair counters below only hold observed
    // pairs for one channel/direction (at most twice the admitted pixel count).
    const ranks = channels.map(() => new Uint32Array(65536));
    for (let position = 0; position < width * height * 4; position += 4096) {
        yield;
        const length = Math.min(4096, width * height * 4 - position), pixels = yield { position, length };
        if (!pixels || (pixels.evaluateSamples ?? pixels.data16 ?? pixels.data).length !== length) throw new Error("Truncated feature pixels");
        for (let i = 0; i < length; i += 4) for (let c = 0; c < channels.length; c++) ranks[c]![quantum(pixels, i, channels[c]!)] = 1;
    }
    let levels = 0;
    for (const rank of ranks) {
        let count = 0;
        for (let i = 0; i < rank.length; i++) {
            if (i % 4096 === 0) yield;
            if (rank[i]) rank[i] = count++;
        }
        levels = Math.max(levels, count);
    }
    const f = (value: number) => Number.isNaN(value) ? "-nan" : formatSignificantMetric(value, precision);
    let text = "  Channel features (horizontal, vertical, left and right diagonals, average):\n";
    for (let c = 0; c < channels.length; c++) {
        const results: number[][] = [];
        for (const [dx, dy] of [[distance, 0], [0, distance], [-distance, distance], [distance, distance]]) {
            const pairs = new Map<number, number>(), rank = ranks[c]!;
            for (let y = 0; y < height; y++) for (let x = 0; x < width; x += 1024) {
                yield;
                const count = Math.min(1024, width - x), neighborY = Math.min(height - 1, y + dy!);
                const left = Math.max(0, Math.min(width - 1, x + dx!)), right = Math.max(0, Math.min(width - 1, x + count - 1 + dx!));
                const current = yield { position: (y * width + x) * 4, length: count * 4 };
                const neighbor = yield { position: (neighborY * width + left) * 4, length: (right - left + 1) * 4 };
                if (!current || !neighbor) throw new Error("Truncated feature pixels");
                for (let i = 0; i < count; i++) {
                    const u = rank[quantum(current, i * 4, channels[c]!)]!;
                    const v = rank[quantum(neighbor, (Math.max(0, Math.min(width - 1, x + i + dx!)) - left) * 4, channels[c]!)]!;
                    const a = u * 65536 + v, b = v * 65536 + u;
                    pairs.set(a, (pairs.get(a) ?? 0) + 1);
                    pairs.set(b, (pairs.get(b) ?? 0) + 1);
                }
            }
            const normalize = 1 / (2 * (width - Math.abs(dx!)) * (height - dy!));
            const marginal = new Float64Array(levels), sums = new Float64Array(2 * levels + 1), differences = new Float64Array(levels);
            let angular = 0, contrast = 0, product = 0, inverse = 0, entropy = 0, iteration = 0;
            for (const [key, count] of pairs) {
                if (iteration++ % 1024 === 0) yield;
                const x = Math.floor(key / 65536), y = key % 65536, p = count * normalize;
                angular += p * p; contrast += (x - y) ** 2 * p; product += x * y * p; inverse += p / (1 + (x - y) ** 2);
                entropy -= p * Math.log2(p);
                marginal[x]! += p; sums[x + y + 2]! += p; differences[Math.abs(x - y)]! += p;
            }
            pairs.clear();
            let mean = 0, square = 0, mass = 0, marginalEntropy = 0, sumAverage = 0, sumEntropy = 0, differenceEntropy = 0, differenceSquare = 0;
            for (let x = 0; x < levels; x++) {
                if (x % 1024 === 0) yield;
                const p = marginal[x]!, d = differences[x]!;
                mean += x * p; square += x * x * p; mass += p;
                if (p) marginalEntropy -= p * Math.log2(p);
                if (d) differenceEntropy -= d * Math.log2(d);
                differenceSquare += d * d;
            }
            // Native excludes the final two rank-sum bins.
            for (let x = 2; x < 2 * levels; x++) {
                if (x % 1024 === 0) yield;
                const p = sums[x]!;
                sumAverage += x * p;
                if (p) sumEntropy -= p * Math.log2(p);
            }
            let variance = 0, sumVariance = 0;
            for (let x = 0; x < levels; x++) {
                if (x % 1024 === 0) yield;
                variance += (x - mean + 1) ** 2 * marginal[x]!;
            }
            for (let x = 2; x < 2 * levels; x++) {
                if (x % 1024 === 0) yield;
                sumVariance += (x - sumEntropy) ** 2 * sums[x]!;
            }
            const deviation = Math.sqrt(square - mean * mean);
            results.push([angular, contrast, (product - mean * mean) / (deviation * deviation), variance, inverse,
                sumAverage, sumVariance, sumEntropy, entropy, (levels ** 2 * differenceSquare - mass * mass) / levels ** 4,
                differenceEntropy, (entropy - 2 * marginalEntropy) / marginalEntropy,
                Math.sqrt(Math.abs(1 - Math.exp(-2 * (2 * mass * marginalEntropy - entropy)))), NaN]);
        }
        text += `    ${names[c]}:\n`;
        for (let i = 0; i < labels.length; i++) {
            const values = results.map(result => result[i]!);
            text += `      ${labels[i]}:\n        ${[...values, values.reduce((sum, value) => sum + value, 0) / 4].map(f).join(", ")}\n`;
        }
    }
    return text;
}

export function* identifyImageFeaturesSteps(image: RgbaImage, distance: number, precision: number): Generator<void, string, void> {
    const steps = identifyFeaturesSteps(image, distance, precision);
    let next = steps.next();
    while (!next.done) {
        yield;
        next = next.value ? steps.next({ data: image.data.subarray(next.value.position, next.value.position + next.value.length),
            data16: image.data16?.subarray(next.value.position, next.value.position + next.value.length),
            evaluateSamples: image.evaluateSamples?.subarray(next.value.position, next.value.position + next.value.length),
            hueSamples: image.hueSamples?.subarray(next.value.position, next.value.position + next.value.length) }) : steps.next();
    }
    return next.value;
}

export async function identifyStoredFeatures(image: StoredRgbaImage, storage: ImageByteStorage, distance: number, precision: number, signal: AbortSignal): Promise<string> {
    const steps = identifyFeaturesSteps(image, distance, precision);
    let next = steps.next();
    while (!next.done) {
        signal.throwIfAborted();
        if (!next.value) { await yieldTurn(signal); next = steps.next(); }
        else {
            const { position, length } = next.value, size = image.storedData16 ? 2 : 1;
            const data = new Uint8Array(await storage.read((image.storedData16?.position ?? image.position) + position * size, length * size, { signal }));
            const inks = image.space === "cmyk" && image.storedHueSamples !== undefined
                ? await storage.read(image.storedHueSamples + position * 8, length * 8, { signal }) : undefined;
            const working = image.storedEvaluateSamples !== undefined
                ? await storage.read(image.storedEvaluateSamples + position * 8, length * 8, { signal }) : undefined;
            next = steps.next({ data, ...(size === 2 ? { data16: new Uint16Array(data.buffer) } : {}),
                ...(working ? { evaluateSamples: new Float64Array(new Uint8Array(working).buffer) } : {}),
                ...(inks ? { hueSamples: new Float64Array(new Uint8Array(inks).buffer) } : {}) });
        }
    }
    return next.value;
}
