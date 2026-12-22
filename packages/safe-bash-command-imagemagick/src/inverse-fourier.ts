import type { RgbaImage } from "@poe-code/image-ast/portable";
import type { CommandContext } from "safe-bash-contracts/command";
import type { ConvolveRequest } from "./convolve-kernel.js";

// The inverse is unnormalized: ImageMagick normally normalizes the forward FFT.
function* inverseLine(real: Float64Array, imaginary: Float64Array, start: number, step: number, size: number, scratch: Float64Array): Generator<undefined, void, unknown> {
    let work = 0;
    if ((size & (size - 1)) !== 0) {
        // Even, non-power-of-two extents are valid too. Retain just one input line.
        for (let k = 0; k < size; k++) {
            scratch[k * 2] = real[start + k * step]!;
            scratch[k * 2 + 1] = imaginary[start + k * step]!;
            if (++work % 1024 === 0) yield;
        }
        for (let x = 0; x < size; x++) {
            let r = 0, i = 0;
            for (let k = 0; k < size; k++) {
                const angle = 2 * Math.PI * k * x / size, c = Math.cos(angle), s = Math.sin(angle);
                r += scratch[k * 2]! * c - scratch[k * 2 + 1]! * s;
                i += scratch[k * 2]! * s + scratch[k * 2 + 1]! * c;
                if (++work % 1024 === 0) yield;
            }
            real[start + x * step] = r;
            imaginary[start + x * step] = i;
        }
        return;
    }
    for (let i = 1, j = 0; i < size; i++) {
        let bit = size / 2;
        for (; j & bit; bit /= 2) j ^= bit;
        j ^= bit;
        if (i < j) {
            const a = start + i * step, b = start + j * step;
            [real[a], real[b]] = [real[b]!, real[a]!];
            [imaginary[a], imaginary[b]] = [imaginary[b]!, imaginary[a]!];
        }
        if (++work % 1024 === 0) yield;
    }
    for (let length = 2; length <= size; length *= 2) {
        for (let base = 0; base < size; base += length) for (let k = 0; k < length / 2; k++) {
            const angle = 2 * Math.PI * k / length, c = Math.cos(angle), s = Math.sin(angle);
            const a = start + (base + k) * step, b = a + length / 2 * step;
            const r = real[b]! * c - imaginary[b]! * s, i = real[b]! * s + imaginary[b]! * c;
            real[b] = real[a]! - r; imaginary[b] = imaginary[a]! - i;
            real[a]! += r; imaginary[a]! += i;
            if (++work % 1024 === 0) yield;
        }
    }
}

export function* inverseFourierPixelSteps(images: readonly Pick<RgbaImage, "width" | "height" | "hasAlpha" | "space">[], polar: boolean, normalize: boolean, memoryBudget?: CommandContext["memoryBudget"]): Generator<ConvolveRequest | undefined, void, Uint8Array | undefined> {
    const base = images[0]!, extent = Math.max(base.width, base.height), size = extent + extent % 2;
    const stride = base.space === "cmyk" ? 5 : 4;
    // Two complex planes, one fallback DFT line, and bounded transfer buffers.
    const release = memoryBudget?.reserve(size * size * stride * 16 + size * 16 + 8 * 16384);
    try {
        yield;
        const real = new Float64Array(size * size * stride), imaginary = new Float64Array(real.length);
        const scratch = new Float64Array(size * 2), half = size / 2;
        for (let y = 0; y < size; y++) for (let x = 0; x <= half; x++) {
            if ((y * (half + 1) + x) % 128 === 0) yield;
            const pair: Float64Array[] = [];
            for (let image = 0; image < 2; image++) {
                const source = images[image]!;
                const position = (Math.min(y, source.height - 1) * source.width + Math.min(x, source.width - 1)) * 4;
                const working = yield { kind: "read", image, evaluate: true, position, length: 4 };
                const samples = working?.length ? new Float64Array(working.slice().buffer)
                    : Float64Array.from(new Uint16Array((yield { kind: "read", image, highDepth: true, position, length: 4 })!.slice().buffer), value => value / 257);
                const hue = yield { kind: "read", image, hue: true, position, length: 4 };
                if (hue?.length) {
                    const inks = new Float64Array(hue.slice().buffer);
                    const values = new Float64Array(stride);
                    for (let channel = 0; channel < 3; channel++) values[channel] = inks[channel]! * 255;
                    values[3] = samples[3]!;
                    if (stride === 5) values[4] = inks[3]! * 255;
                    pair.push(values);
                } else pair.push(samples);
            }
            // Native consumes the centered left half-spectrum, conjugates its
            // phase, then uses a complex-to-real inverse (the right half is redundant).
            const u = half - x, v = x === half ? (y + half) % size : (size + half - y) % size;
            const position = (v * size + u) * stride;
            for (let channel = 0; channel < stride; channel++) {
                if (channel === 3 && !base.hasAlpha) continue;
                const a = pair[0]![channel] ?? 0, b = pair[1]![channel] ?? 0;
                const phase = (polar ? 2 * Math.PI * (b / 255 - 0.5) : b) * (x < half ? -1 : 1);
                real[position + channel] = polar ? a * Math.cos(phase) : a;
                imaginary[position + channel] = polar ? a * Math.sin(phase) : phase;
            }
        }
        for (let y = 0; y < size; y++) {
            yield;
            for (let x = half + 1; x < size; x++) {
                const target = (y * size + x) * stride, source = (((size - y) % size) * size + size - x) * stride;
                for (let channel = 0; channel < stride; channel++) {
                    real[target + channel] = real[source + channel]!;
                    imaginary[target + channel] = -imaginary[source + channel]!;
                }
                if (x % 1024 === 0) yield;
            }
        }
        for (let channel = 0; channel < stride; channel++) {
            if (channel === 3 && !base.hasAlpha) continue;
            for (let axis = 0; axis < 2; axis++) for (let line = 0; line < size; line++) {
                yield;
                yield* inverseLine(real, imaginary, (axis === 0 ? line * size : line) * stride + channel, axis === 0 ? stride : size * stride, size, scratch);
            }
        }
        const scale = normalize ? 1 / (size * size) : 1;
        for (let y = 0; y < base.height; y++) for (let x = 0; x < base.width; x += 512) {
            yield;
            const count = Math.min(512, base.width - x), position = (y * base.width + x) * 4;
            const samples = new Float64Array(count * 4), inks = stride === 5 ? new Float64Array(count * 4) : undefined;
            for (let pixel = 0; pixel < count; pixel++) {
                const source = (y * size + x + pixel) * stride;
                for (let channel = 0; channel < 4; channel++) samples[pixel * 4 + channel] = channel === 3 && !base.hasAlpha ? 255 : real[source + channel]! * scale;
                if (inks) {
                    inks[pixel * 4 + 3] = real[source + 4]! * scale / 255;
                    for (let channel = 0; channel < 3; channel++) {
                        inks[pixel * 4 + channel] = samples[pixel * 4 + channel]! / 255;
                        samples[pixel * 4 + channel] = (255 - samples[pixel * 4 + channel]!) * (1 - inks[pixel * 4 + 3]!);
                    }
                }
            }
            if (inks) yield { kind: "write", hue: true, position, data: new Uint8Array(inks.buffer) };
            yield { kind: "write", evaluate: true, position, data: new Uint8Array(samples.buffer) };
            const encoded = Uint16Array.from(samples, value => Math.max(0, Math.min(65535, Math.round(value * 257))));
            yield { kind: "write", highDepth: true, position, data: new Uint8Array(encoded.buffer) };
        }
    } finally { release?.(); }
}
