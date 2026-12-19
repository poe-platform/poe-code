import { fontTextLines, type TextDirection } from "./direction.js";
import createFontRuntime from "./runtime.js";

export interface TextSpacing { fontEncoding?: number; direction?: TextDirection; kerning: number; interwordSpacing: number; interlineSpacing: number }

export function measureFontLabel(bytes: Uint8Array, text: string, width: number, height: number, pointsize: number | undefined, density: number, strokeWidth: number, signal?: AbortSignal, spacing?: TextSpacing) {
    if (bytes.length > 16 * 1024 * 1024) throw new Error("font exceeds memory limit");
    signal?.throwIfAborted();
    const runtime = createFontRuntime({ locateFile: path => path });
    const pointer = runtime._malloc(bytes.length);
    if (!pointer) throw new Error("font exceeds memory limit");
    try {
        runtime.HEAPU8.set(bytes, pointer);
        const lines = fontTextLines(text, spacing?.direction, undefined, signal);
        const multiline = lines.filter(line => line.length > 0).length > 1;
        const measure = (size: number) => {
            runtime._font_close();
            if (runtime._font_open(pointer, bytes.length, size, density, density)) throw new Error("unable to read font");
            if (spacing?.fontEncoding !== undefined && runtime._font_encoding(spacing.fontEncoding)) throw new Error("font does not support encoding");
            const metric = runtime._font_metrics() / 4;
            const lineHeight = (runtime.HEAP32[metric]! - runtime.HEAP32[metric + 1]!) / 64;
            const underline = runtime.HEAP32[metric + 3]! / 64;
            let widest = 0, bearing = 0;
            for (const line of lines) {
                let advance = 0, previous = 0, left = 0, lastAdvance = 0, lastBound = 0;
                for (const char of line) {
                    signal?.throwIfAborted();
                    const address = runtime._font_glyph(char.codePointAt(0)!);
                    if (!address) throw new Error("unable to render font glyph");
                    const at = address / 4, values = runtime.HEAP32, id = values[at + 7]!;
                    lastAdvance = spacing?.kerning || multiline ? values[at + 6]! / 64 : Math.round(values[at + 10]! / 1024) / 64;
                    lastBound = values[at + 9]! / 64;
                    left = Math.min(left, values[at + 8]! / 64);
                    advance += runtime._font_kerning(previous, id, spacing?.kerning || multiline ? 0 : 1) / 64 + (char === " " && spacing?.interwordSpacing ? spacing.interwordSpacing : lastAdvance) + (previous ? spacing?.kerning ?? 0 : 0);
                    previous = id;
                }
                const extent = Math.ceil(advance + Math.max(0, lastBound - lastAdvance));
                if (extent > widest) { widest = extent; bearing = left; }
            }
            return { width: widest + (bearing < 0 ? 2 * Math.ceil(-bearing + 0.5) : 0), height: lines.length * lineHeight + (lines.length - 1) * (spacing?.interlineSpacing ?? 0), underline };
        };
        const autoFit = pointsize === undefined;
        pointsize ??= 12;
        let metrics = measure(pointsize);
        // One-axis labels fit even with -pointsize; boxed labels fit only without it.
        if (text && ((width === 0) !== (height === 0) || autoFit && width && height)) {
            let low = 1, high = pointsize;
            for (let attempt = 0; attempt < 32; attempt++, high *= 2) {
                metrics = measure(high);
                const exceedsWidth = Math.floor(metrics.width + strokeWidth + 0.5) > width;
                const exceedsHeight = Math.floor(metrics.height - metrics.underline + strokeWidth + 0.5) > height;
                if (width && height) {
                    if (exceedsWidth && exceedsHeight) break;
                    if (!exceedsWidth && !exceedsHeight) low = high;
                } else if (width && exceedsWidth || height && exceedsHeight) break;
            }
            while (high - low > 0.5) {
                pointsize = (low + high) / 2;
                metrics = measure(pointsize);
                if ((!width || Math.floor(metrics.width + strokeWidth + 0.5) < width)
                    && (!height || Math.floor(metrics.height - metrics.underline + strokeWidth + 0.5) < height)) low = pointsize + 0.5;
                else high = pointsize - 0.5;
            }
            pointsize = Math.floor(low - 0.5);
            metrics = measure(pointsize);
        }
        return {
            width: width || Math.max(1, Math.floor(metrics.width + strokeWidth + 0.5)),
            height: height || Math.max(1, Math.floor(metrics.height + strokeWidth + 0.5)),
            pointsize
        };
    } finally { runtime._font_close(); runtime._free(pointer); }
}
