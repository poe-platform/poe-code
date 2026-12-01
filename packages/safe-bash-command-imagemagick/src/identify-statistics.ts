import type { RgbaImage, StoredRgbaImage, ImageByteStorage } from "@poe-code/image-ast/portable";
import { yieldTurn } from "safe-bash-contracts/yield";
import { rgbToCmyk } from "./colorspace-cmyk.js";
import { formatSignificantMetric } from "./compare-kernel.js";

type Pixels = { data: Uint8Array; data16?: Uint16Array | undefined; hueSamples?: Float64Array | undefined; evaluateSamples?: Float64Array | undefined };
type Read = { position: number; length: number };

export function* identifyStatisticsSteps(image: Pick<RgbaImage, "width" | "height" | "space" | "hasAlpha" | "depth" | "bitsPerSample" | "properties" | "evaluateSamples"> & Pick<StoredRgbaImage, "storedEvaluateSamples">, precision = 6): Generator<Read | undefined, string, Pixels | undefined> {
    const gray = image.space === "b-w" || image.space === "grey16";
    const names = image.space === "cmyk" ? ["Cyan", "Magenta", "Yellow", "Black"] : gray ? ["Gray"] : ["Red", "Green", "Blue"];
    const channels = image.space === "cmyk" ? [0, 1, 2, 8] : gray ? [0] : [0, 1, 2];
    if (image.hasAlpha) { names.push("Alpha"); channels.push(3); }
    // TIFF keeps its floating samples in a working plane; inherited PNG text alone is not a sample type.
    const floating = image.depth === "float" || image.depth === "double" || image.properties?.["quantum:format"] === "floating-point"
        && (image.evaluateSamples !== undefined || image.storedEvaluateSamples !== undefined);
    const range = image.depth === "ushort" || floating ? 65535 : 255;
    const displayRange = floating ? 65535 : 2 ** (image.bitsPerSample ?? (image.depth === "ushort" ? 16 : image.depth === "bit" ? 1 : 8)) - 1;
    const histograms = channels.map(() => new Float64Array(range + 1));
    const count = image.width * image.height;
    // Online central moments preserve signed working samples with constant memory.
    const moments = channels.map(() => ({ min: Infinity, max: -Infinity, mean: 0, second: 0, third: 0, fourth: 0 }));
    let workingSamples = false;
    const quantum = new Float32Array(1), bits = new Uint32Array(quantum.buffer);
    let medianBins: Float64Array[] = [];
    const upperBins = channels.map(() => 0), ranks = channels.map(() => Math.floor((count - 1) / 2));
    // Two cooperative radix passes select the lower median with fixed memory.
    for (let pass = 0; pass < 2; pass++) {
        for (let position = 0; position < count * 4; position += 2048) {
            yield;
            const length = Math.min(2048, count * 4 - position), chunk = yield { position, length };
            const samples = chunk?.evaluateSamples ?? chunk?.data16 ?? chunk?.data;
            if (!samples || samples.length !== length) throw new Error("Truncated statistics pixels");
            const sampleRange = chunk!.evaluateSamples ? 255 : chunk!.data16 ? 65535 : 255;
            workingSamples ||= chunk!.evaluateSamples !== undefined;
            if (chunk!.evaluateSamples && !medianBins.length) medianBins = channels.map(() => new Float64Array(65536));
            for (let i = 0; i < length; i += 4) for (let c = 0; c < channels.length; c++) {
                const channel = channels[c]!;
                const value = image.space === "cmyk" && channel !== 3
                    ? (chunk!.hueSamples ? chunk!.hueSamples[i + (channel === 8 ? 3 : channel)]!
                        : rgbToCmyk(samples[i]! / sampleRange, samples[i + 1]! / sampleRange, samples[i + 2]! / sampleRange)[channel === 8 ? 3 : channel]!) * range
                    : samples[i + channel]! * range / sampleRange;
                if (chunk!.evaluateSamples) {
                    // Native HDRI quanta are float32 Q16, including signed and fractional values.
                    quantum[0] = value * 65535 / range;
                    const key = (bits[0]! & 0x80000000 ? ~bits[0]! : bits[0]! ^ 0x80000000) >>> 0;
                    if (pass === 1) {
                        if (key >>> 16 === upperBins[c]) medianBins[c]![key & 65535]!++;
                        continue;
                    }
                    medianBins[c]![key >>> 16]!++;
                    const moment = moments[c]!, n = (position + i) / 4 + 1;
                    const delta = value - moment.mean, step = delta / n, term = delta * step * (n - 1);
                    moment.min = Math.min(moment.min, value); moment.max = Math.max(moment.max, value);
                    moment.fourth += term * step ** 2 * (n * n - 3 * n + 3) + 6 * step ** 2 * moment.second - 4 * step * moment.third;
                    moment.third += term * step * (n - 2) - 3 * step * moment.second;
                    moment.second += term;
                    moment.mean += step;
                }
                histograms[c]![Math.max(0, Math.min(range, Math.round(value)))]!++;
            }
        }
        if (!workingSamples) break;
        if (pass === 0) for (let c = 0; c < channels.length; c++) {
            const bins = medianBins[c]!;
            let upper = 0;
            for (; upper < 65535 && ranks[c]! >= bins[upper]!; upper++) {
                if (upper % 4096 === 0) yield;
                ranks[c]! -= bins[upper]!;
            }
            upperBins[c] = upper;
            bins.fill(0);
        }
    }
    const results = [];
    for (const histogram of histograms) {
        let min = range, max = 0, mean = 0, median = 0, cumulative = 0, distinct = 0, entropy = 0;
        for (let value = 0; value <= range; value++) {
            if (value % 4096 === 0) yield;
            const frequency = histogram[value]!;
            if (!frequency) continue;
            min = Math.min(min, value); max = value; mean += value * frequency / count;
            if (cumulative < Math.ceil(count / 2)) median = value;
            cumulative += frequency; distinct++;
            const probability = frequency / count;
            entropy -= probability * Math.log2(probability);
        }
        let second = 0, third = 0, fourth = 0;
        for (let value = min; value <= max; value++) {
            if (value % 4096 === 0) yield;
            const delta = value - mean, frequency = histogram[value]!;
            second += frequency * delta ** 2; third += frequency * delta ** 3; fourth += frequency * delta ** 4;
        }
        if (workingSamples) {
            const c = results.length, bins = medianBins[c]!;
            ({ min, max, mean, second, third, fourth } = moments[c]!);
            let lower = 0;
            for (; lower < 65535 && ranks[c]! >= bins[lower]!; lower++) {
                if (lower % 4096 === 0) yield;
                ranks[c]! -= bins[lower]!;
            }
            const key = ((upperBins[c]! << 16) | lower) >>> 0;
            bits[0] = key & 0x80000000 ? key ^ 0x80000000 : ~key;
            median = quantum[0]! * range / 65535;
        }
        const deviation = Math.sqrt(second / Math.max(1, count - 1));
        results.push({ min, max, mean, median, deviation, kurtosis: deviation ? fourth / count / deviation ** 4 - 3 : 0, skewness: deviation ? third / count / deviation ** 3 : 0, entropy: distinct > 1 ? entropy / Math.log2(distinct) : 0 });
    }
    if (!gray) {
        const overall = { ...results[0]! };
        for (const key of ["mean", "median", "deviation", "kurtosis", "skewness", "entropy"] as const) overall[key] = results.reduce((sum, result) => sum + result[key], 0) / results.length;
        overall.min = Math.min(...results.map(result => result.min));
        overall.max = Math.max(...results.map(result => result.max));
        results.push(overall);
    }
    const f = (value: number) => formatSignificantMetric(value, precision);
    let text = `  Channel statistics:\n    Pixels: ${count}\n`;
    for (let c = 0; c < results.length; c++) {
        if (c === names.length) text += "  Image statistics:\n";
        const result = results[c]!;
        text += `    ${names[c] ?? "Overall"}:\n`;
        for (const [label, value] of [["min", result.min], ["max", result.max], ["mean", result.mean], ["median", result.median], ["standard deviation", result.deviation]] as const) text += `      ${label}: ${f(value * displayRange / range)}${label === "min" ? "  " : " "}(${f(value / range)})\n`;
        for (const key of ["kurtosis", "skewness", "entropy"] as const) text += `      ${key}: ${f(result[key])}\n`;
    }
    return text;
}

export async function identifyStoredStatistics(image: StoredRgbaImage, storage: ImageByteStorage, precision: number, signal: AbortSignal): Promise<string> {
    const steps = identifyStatisticsSteps(image, precision);
    let next = steps.next();
    while (!next.done) {
        signal.throwIfAborted();
        if (!next.value) { await yieldTurn(signal); next = steps.next(); }
        else {
            const { position, length } = next.value, size = image.storedData16 ? 2 : 1;
            const bytes = await storage.read((image.storedData16?.position ?? image.position) + position * size, length * size, { signal });
            const data = new Uint8Array(bytes);
            const inks = image.space === "cmyk" && image.storedHueSamples !== undefined
                ? await storage.read(image.storedHueSamples + position * 8, length * 8, { signal }) : undefined;
            const working = image.storedEvaluateSamples !== undefined
                ? await storage.read(image.storedEvaluateSamples + position * 8, length * 8, { signal }) : undefined;
            next = steps.next({ data, ...(working ? { evaluateSamples: new Float64Array(new Uint8Array(working).buffer) } : {}), ...(size === 2 ? { data16: new Uint16Array(data.buffer) } : {}),
                ...(inks ? { hueSamples: new Float64Array(new Uint8Array(inks).buffer) } : {}) });
        }
    }
    return next.value;
}
