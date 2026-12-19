import type { RgbaImage, StoredRgbaImage } from "@poe-code/image-ast/portable";
import type { ConvolveRequest } from "./convolve-kernel.js";

export function parseGuidedFilterGeometry(raw: string): { radius: number; epsilon: number; subsampling: number } {
    const parts: string[] = [];
    let start = 0;
    for (let i = 0; i < raw.length; i++) {
        if (raw[i]?.toLowerCase() !== "x" && !(raw[i] === "+" && i > start && raw[i - 1]?.toLowerCase() !== "e")) continue;
        parts.push(raw.slice(start, i));
        if (raw[i] === "+" && parts.length === 1) parts.push("0.01");
        start = i + 1;
    }
    parts.push(raw.slice(start));
    const values = parts.map(Number), [radius = 0, epsilon = 0.01, subsampling = 1] = values;
    if (parts.length > 3 || parts.some((part, i) => part.trim() === "" || Number.parseFloat(part) !== values[i]) ||
        !values.every(Number.isFinite) || radius < 0 || radius > Number.MAX_SAFE_INTEGER || epsilon <= 0 || subsampling < 1 || subsampling > Number.MAX_SAFE_INTEGER)
        throw new Error(`Invalid guided-filter geometry '${raw}'`);
    return { radius, epsilon, subsampling };
}

/** Clipped, separable running means: O(width * height), including initialization. */
function* boxMean(source: Float64Array, destination: Float64Array, scratch: Float64Array, width: number, height: number, radius: number): Generator<undefined> {
    for (let y = 0; y < height; y++) {
        let sum = 0;
        for (let x = 0; x <= Math.min(radius, width - 1); x++) {
            if (x % 1024 === 0) yield;
            sum += source[y * width + x]!;
        }
        for (let x = 0; x < width; x++) {
            if (x % 1024 === 0) yield;
            scratch[y * width + x] = sum / (Math.min(width - 1, x + radius) - Math.max(0, x - radius) + 1);
            if (x + radius + 1 < width) sum += source[y * width + x + radius + 1]!;
            if (x >= radius) sum -= source[y * width + x - radius]!;
        }
    }
    for (let x = 0; x < width; x++) {
        let sum = 0;
        for (let y = 0; y <= Math.min(radius, height - 1); y++) {
            if (y % 1024 === 0) yield;
            sum += scratch[y * width + x]!;
        }
        for (let y = 0; y < height; y++) {
            if (y % 1024 === 0) yield;
            destination[y * width + x] = sum / (Math.min(height - 1, y + radius) - Math.max(0, y - radius) + 1);
            if (y + radius + 1 < height) sum += scratch[(y + radius + 1) * width + x]!;
            if (y >= radius) sum -= scratch[(y - radius) * width + x]!;
        }
    }
}

/** Self-guide each channel; filter alpha first to normalize premultiplied colors. */
export function* guidedFilterPixelSteps(image: Pick<RgbaImage, "width" | "height" | "hasAlpha" | "space" | "hueSamples" | "evaluateSamples"> & Partial<Pick<StoredRgbaImage, "storedHueSamples" | "storedEvaluateSamples">>, geometry: ReturnType<typeof parseGuidedFilterGeometry>, channels?: { r: boolean; g: boolean; b: boolean; a: boolean; k?: boolean }): Generator<ConvolveRequest | undefined, void, Uint8Array | undefined> {
    const { width, height } = image, count = width * height;
    const factor = Math.min(Math.round(geometry.subsampling), width, height);
    const sw = Math.ceil(width / factor), sh = Math.ceil(height / factor), size = sw * sh;
    const radius = Math.max(1, Math.round(Math.round(Math.min(Math.max(1, geometry.radius), Math.max(width, height))) / factor));
    const epsilon = Math.max(geometry.epsilon, 1e-12), cmyk = image.space === "cmyk", stride = cmyk ? 5 : 4;
    // Bound the working planes before allocating from image dimensions.
    const bytes = (count * (stride + 1 + (image.hasAlpha ? 1 : 0)) + size * (factor > 1 ? 4 : 3)) * 8;
    if (!Number.isSafeInteger(count) || width < 1 || height < 1 || !Number.isFinite(bytes) || bytes > 128 * 1024 * 1024)
        throw new Error("guided-filter working memory exceeds 128 MiB");
    const pixels = new Float64Array(count * stride), plane = new Float64Array(count);
    const alpha = image.hasAlpha ? new Float64Array(count) : undefined;
    const sub = factor === 1 ? plane : new Float64Array(size);
    const mean = new Float64Array(size), a = new Float64Array(size), scratch = new Float64Array(size);
    const hue = !cmyk && (!!image.hueSamples || image.storedHueSamples !== undefined);
    const evaluate = !!image.evaluateSamples || image.storedEvaluateSamples !== undefined;
    for (let start = 0; start < count; start += 512) {
        const length = Math.min(512, count - start) * 4;
        const raw = yield { kind: "read", hue, evaluate: !hue && evaluate, highDepth: true, position: start * 4, length };
        if (!raw || raw.length !== length * (hue || evaluate ? 8 : 2)) throw new Error("Truncated guided-filter pixels");
        const samples = hue || evaluate ? new Float64Array(raw.slice().buffer) : new Uint16Array(raw.slice().buffer);
        const scale = hue ? 1 : evaluate ? 255 : 65535;
        let inks: Float64Array | undefined;
        if (cmyk) {
            const rawInks = yield { kind: "read", hue: true, position: start * 4, length };
            if (!rawInks || rawInks.length !== length * 8) throw new Error("Truncated guided-filter inks");
            inks = new Float64Array(rawInks.slice().buffer);
        }
        for (let i = 0; i < length / 4; i++) {
            for (let c = 0; c < 4; c++) pixels[(start + i) * stride + c] = cmyk && c !== 3 ? inks![i * 4 + c]! : samples[i * 4 + c]! / scale;
            if (inks) pixels[(start + i) * stride + 4] = inks[i * 4 + 3]!;
        }
    }
    const selected = channels ? [channels.r, channels.g, channels.b, channels.a, channels.k] : [true, true, true, true, true];
    for (const channel of cmyk ? [3, 0, 1, 2, 4] : [3, 0, 1, 2]) {
        if (channel === 3 ? !image.hasAlpha : !selected[channel]) continue;
        for (let i = 0; i < count; i++) {
            if (i % 1024 === 0) yield;
            plane[i] = pixels[i * stride + channel]! * (alpha && channel !== 3 ? pixels[i * stride + 3]! : 1);
        }
        if (factor > 1) {
            let work = 0;
            for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) {
                let sum = 0;
                const bottom = Math.min(height, (y + 1) * factor), right = Math.min(width, (x + 1) * factor);
                for (let v = y * factor; v < bottom; v++) for (let u = x * factor; u < right; u++) {
                    if (work++ % 1024 === 0) yield;
                    sum += plane[v * width + u]!;
                }
                sub[y * sw + x] = sum / ((bottom - y * factor) * (right - x * factor));
            }
        }
        yield* boxMean(sub, mean, scratch, sw, sh, radius);
        for (let i = 0; i < size; i++) {
            if (i % 1024 === 0) yield;
            a[i] = sub[i]! * sub[i]!;
        }
        yield* boxMean(a, a, scratch, sw, sh, radius);
        for (let i = 0; i < size; i++) {
            if (i % 1024 === 0) yield;
            const variance = Math.max(0, a[i]! - mean[i]! * mean[i]!);
            a[i] = variance / (variance + epsilon);
            mean[i] = mean[i]! * (1 - a[i]!);
        }
        yield* boxMean(a, a, scratch, sw, sh, radius);
        yield* boxMean(mean, mean, scratch, sw, sh, radius);
        for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
            const i = y * width + x;
            if (i % 1024 === 0) yield;
            const sx = Math.max(0, Math.min(sw - 1, (x - (factor - 1) / 2) / factor));
            const sy = Math.max(0, Math.min(sh - 1, (y - (factor - 1) / 2) / factor));
            const x0 = Math.floor(sx), y0 = Math.floor(sy), x1 = Math.min(x0 + 1, sw - 1), y1 = Math.min(y0 + 1, sh - 1);
            const dx = sx - x0, dy = sy - y0;
            const interpolate = (p: Float64Array): number => (p[y0 * sw + x0]! * (1 - dx) + p[y0 * sw + x1]! * dx) * (1 - dy) + (p[y1 * sw + x0]! * (1 - dx) + p[y1 * sw + x1]! * dx) * dy;
            let value = interpolate(a) * plane[i]! + interpolate(mean);
            if (channel === 3) alpha![i] = Math.max(0, Math.min(1, value));
            else if (alpha) value = alpha[i]! > 1e-12 ? value / alpha[i]! : pixels[i * stride + channel]!;
            // Keep original alpha until all colors have been premultiplied.
            if (channel !== 3) pixels[i * stride + channel] = value;
        }
    }
    for (let start = 0; start < count; start += 512) {
        const length = Math.min(512, count - start) * 4, rgba = new Float64Array(length);
        const working = hue || cmyk ? new Float64Array(length) : undefined;
        for (let i = 0; i < length / 4; i++) {
            const p = (start + i) * stride;
            for (let c = 0; c < 3; c++) {
                rgba[i * 4 + c] = (cmyk ? (1 - pixels[p + c]!) * (1 - pixels[p + 4]!) : pixels[p + c]!) * 255;
                if (working) working[i * 4 + c] = pixels[p + c]!;
            }
            rgba[i * 4 + 3] = (alpha && selected[3] ? alpha[start + i]! : pixels[p + 3]!) * 255;
            if (working) working[i * 4 + 3] = cmyk ? pixels[p + 4]! : rgba[i * 4 + 3]! / 255;
        }
        if (working) yield { kind: "write", hue: true, position: start * 4, data: new Uint8Array(working.buffer) };
        yield { kind: "write", evaluate: true, position: start * 4, data: new Uint8Array(rgba.buffer) };
        const bounded = Uint16Array.from(rgba, value => Math.round(Math.max(0, Math.min(65535, value * 257))));
        yield { kind: "write", highDepth: true, position: start * 4, data: new Uint8Array(bounded.buffer) };
        yield { kind: "write", position: start * 4, data: Uint8Array.from(rgba, value => Math.round(Math.max(0, Math.min(255, value)))) };
    }
}
