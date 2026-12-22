import type { RgbaImage } from "@poe-code/image-ast/portable";
import type { ConvolveRequest } from "./convolve-kernel.js";

// In-place radix-2 FFT. Yield by work, including permutation and every butterfly
// stage, so a frozen Worker clock does not prevent cancellation.
function* radix2(real: Float64Array, imaginary: Float64Array, inverse = false): Generator<undefined> {
    const n = real.length;
    let work = 0;
    for (let i = 1, j = 0; i < n; i++) {
        if (++work % 1024 === 0) yield;
        let bit = n / 2;
        while (j >= bit) { j -= bit; bit /= 2; }
        j += bit;
        if (i < j) {
            [real[i], real[j]] = [real[j]!, real[i]!];
            [imaginary[i], imaginary[j]] = [imaginary[j]!, imaginary[i]!];
        }
    }
    for (let size = 2; size <= n; size *= 2) {
        for (let k = 0; k < size / 2; k++) {
            // Symmetric twiddles preserve exact cancellation at quarter turns.
            const cos = Math.sin(2 * Math.PI * (size / 4 - k) / size);
            const sin = (inverse ? 1 : -1) * Math.sin(2 * Math.PI * Math.min(k, size / 2 - k) / size);
            for (let start = k; start < n; start += size) {
                if (++work % 1024 === 0) yield;
                const end = start + size / 2;
                const r = real[end]! * cos - imaginary[end]! * sin;
                const im = real[end]! * sin + imaginary[end]! * cos;
                real[end] = real[start]! - r; imaginary[end] = imaginary[start]! - im;
                real[start]! += r; imaginary[start]! += im;
            }
        }
    }
    if (inverse) for (let i = 0; i < n; i++) {
        if (++work % 1024 === 0) yield;
        real[i]! /= n; imaginary[i]! /= n;
    }
}

// Bluestein reduces arbitrary even extents to radix-2 convolution: O(n log n),
// including prime factors, without padding the visible frequency grid.
function* fft(real: Float64Array, imaginary: Float64Array): Generator<undefined> {
    const n = real.length;
    if (Number.isInteger(Math.log2(n))) { yield* radix2(real, imaginary); return; }
    const length = 2 ** Math.ceil(Math.log2(2 * n - 1));
    const ar = new Float64Array(length), ai = new Float64Array(length);
    const br = new Float64Array(length), bi = new Float64Array(length);
    for (let i = 0; i < n; i++) {
        if (i % 1024 === 0) yield;
        const angle = Math.PI * (i * i % (2 * n)) / n, cos = Math.cos(angle), sin = Math.sin(angle);
        ar[i] = real[i]! * cos + imaginary[i]! * sin;
        ai[i] = imaginary[i]! * cos - real[i]! * sin;
        br[i] = cos; bi[i] = sin;
        if (i) { br[length - i] = cos; bi[length - i] = sin; }
    }
    yield* radix2(ar, ai); yield* radix2(br, bi);
    for (let i = 0; i < length; i++) {
        if (i % 1024 === 0) yield;
        const r = ar[i]! * br[i]! - ai[i]! * bi[i]!;
        ai[i] = ar[i]! * bi[i]! + ai[i]! * br[i]!; ar[i] = r;
    }
    yield* radix2(ar, ai, true);
    for (let i = 0; i < n; i++) {
        if (i % 1024 === 0) yield;
        const angle = Math.PI * (i * i % (2 * n)) / n, cos = Math.cos(angle), sin = Math.sin(angle);
        real[i] = ar[i]! * cos + ai[i]! * sin;
        imaginary[i] = ai[i]! * cos - ar[i]! * sin;
    }
}

/** Two stacked planes. The intermediate complex raster uses caller storage;
 * only one scanline and FFT workspace are resident, with bounded I/O chunks. */
export function* fourierPixelSteps(image: Pick<RgbaImage, "width" | "hasAlpha" | "space">, columns: boolean, polar: boolean, normalize: boolean): Generator<ConvolveRequest | undefined, void, Uint8Array | undefined> {
    const n = image.width, plane = n * n * 4;
    const hue = !!(yield { kind: "read", hue: true, position: 0, length: 4 })?.length;
    const cmyk = image.space === "cmyk" && hue, stride = cmyk ? 5 : 4;
    const real = new Float64Array(n * stride), imaginary = new Float64Array(n * stride);
    const r = new Float64Array(n), im = new Float64Array(n);
    function* read(position: number, count: number): Generator<ConvolveRequest, Float64Array, Uint8Array | undefined> {
        const working = yield { kind: "read", evaluate: true, position, length: count * 4 };
        const rgba = working?.length ? new Float64Array(working.slice().buffer)
            : Float64Array.from(new Uint16Array((yield { kind: "read", highDepth: true, position, length: count * 4 })!.slice().buffer), value => value / 257);
        if (!hue) return rgba;
        const native = new Float64Array((yield { kind: "read", hue: true, position, length: count * 4 })!.slice().buffer);
        const samples = new Float64Array(count * stride);
        for (let i = 0; i < count; i++) {
            for (let c = 0; c < 3; c++) samples[i * stride + c] = native[i * 4 + c]! * 255;
            samples[i * stride + 3] = rgba[i * 4 + 3]!;
            if (cmyk) samples[i * stride + 4] = native[i * 4 + 3]! * 255;
        }
        return samples;
    }
    function* write(samples: Float64Array, position: number): Generator<ConvolveRequest> {
        const count = samples.length / stride, rgba = new Float64Array(count * 4);
        const native = hue ? new Float64Array(count * 4) : undefined;
        for (let i = 0; i < count; i++) {
            for (let c = 0; c < 4; c++) rgba[i * 4 + c] = samples[i * stride + c]!;
            if (native) {
                for (let c = 0; c < 4; c++) native[i * 4 + c] = samples[i * stride + (cmyk && c === 3 ? 4 : c)]! / 255;
                if (cmyk) for (let c = 0; c < 3; c++) rgba[i * 4 + c] = (1 - native[i * 4 + c]!) * (1 - native[i * 4 + 3]!) * 255;
            }
        }
        yield { kind: "write", evaluate: true, position, data: new Uint8Array(rgba.buffer) };
        if (native) yield { kind: "write", hue: true, position, data: new Uint8Array(native.buffer) };
        if (columns) {
            const bounded = Uint16Array.from(rgba, value => Math.max(0, Math.min(65535, Math.round(value * 257))));
            yield { kind: "write", highDepth: true, position, data: new Uint8Array(bounded.buffer) };
        }
    }
    for (let line = 0; line < (columns ? n / 2 + 1 : n); line++) {
        yield;
        imaginary.fill(0);
        for (let start = 0; start < n;) {
            const count = columns ? 1 : Math.min(512, n - start);
            const position = (columns ? start * n + line : line * n + start) * 4;
            real.set(yield* read(position, count), start * stride);
            if (columns) imaginary.set(yield* read(plane + position, 1), start * stride);
            start += count;
            if (start % 512 === 0) yield;
        }
        for (let channel = 0; channel < stride; channel++) {
            if (channel === 3 && !image.hasAlpha) continue;
            for (let i = 0; i < n; i++) {
                if (i % 1024 === 0) yield;
                r[i] = real[i * stride + channel]!; im[i] = imaginary[i * stride + channel]!;
            }
            yield* fft(r, im);
            for (let i = 0; i < n; i++) {
                if (i % 1024 === 0) yield;
                real[i * stride + channel] = r[i]!; imaginary[i * stride + channel] = im[i]!;
            }
        }
        if (!columns) {
            for (let start = 0; start < n; start += 512) {
                yield;
                const position = (line * n + start) * 4;
                yield* write(real.slice(start * stride, (start + 512) * stride), position);
                yield* write(imaginary.slice(start * stride, (start + 512) * stride), plane + position);
            }
            continue;
        }
        // Reconstruct from the real-input half-spectrum as FFTW does. In
        // particular atan2(+0, negative) becomes -pi on the mirrored half.
        for (let y = 0; y < n; y++) {
            if (y % 256 === 0) yield;
            for (const mirror of line === 0 ? [false] : line === n / 2 ? [true] : [false, true]) {
                const x = n / 2 + (mirror ? -line : line);
                const row = (n / 2 + (mirror ? -y : y) + n) % n;
                const position = (row * n + x) * 4;
                for (let part = 0; part < 2; part++) {
                    const samples = new Float64Array(stride);
                    for (let channel = 0; channel < stride; channel++) {
                        if (channel === 3 && !image.hasAlpha) { samples[channel] = 255; continue; }
                        const scale = normalize ? n * n : 1;
                        const re = real[y * stride + channel]! / scale, imaginaryPart = imaginary[y * stride + channel]! / scale;
                        samples[channel] = polar ? part === 0 ? Math.hypot(re, imaginaryPart)
                            : 255 * (0.5 + (mirror ? -1 : 1) * Math.atan2(imaginaryPart === 0 ? 0 : imaginaryPart, re) / (2 * Math.PI))
                            : part === 0 ? re : (mirror ? -1 : 1) * imaginaryPart;
                    }
                    yield* write(samples, part * plane + position);
                }
            }
        }
    }
}
