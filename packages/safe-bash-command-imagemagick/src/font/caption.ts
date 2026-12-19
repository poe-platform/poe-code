import type { GravityPosition, RgbaColor } from "@poe-code/image-ast/portable";
import type { TextSpacing } from "./label.js";
import { fontTextLines, fontTextControl } from "./direction.js";
import createFontRuntime from "./runtime.js";

export function wrapFontCaption(bytes: Uint8Array, text: string, width: number, pointsize: number, density: number, strokeWidth: number, signal?: AbortSignal, split = false, spacing?: TextSpacing): string[] {
    if (text.length > 65536) throw new Error("font text exceeds layout limit");
    if (bytes.length > 16 * 1024 * 1024) throw new Error("font exceeds memory limit");
    signal?.throwIfAborted();
    const runtime = createFontRuntime({ locateFile: path => path });
    const pointer = runtime._malloc(bytes.length);
    if (!pointer) throw new Error("font exceeds memory limit");
    try {
        runtime.HEAPU8.set(bytes, pointer);
        if (runtime._font_open(pointer, bytes.length, pointsize, density, density)) throw new Error("unable to read font");
        if (spacing?.fontEncoding !== undefined && runtime._font_encoding(spacing.fontEncoding)) throw new Error("font does not support encoding");
        const lines: string[] = [], chars = [...text];
        let start = 0, advance = 0, previous = 0, lastSpace = -1;
        for (let i = 0; i < chars.length; i++) {
            const char = chars[i]!;
            if (char === "\n") {
                lines.push(chars.slice(start, i).join(""));
                start = i + 1; advance = previous = 0; lastSpace = -1;
                continue;
            }
            if (fontTextControl(char)) continue;
            signal?.throwIfAborted();
            const address = runtime._font_glyph(char.codePointAt(0)!);
            if (!address) throw new Error("unable to render font glyph");
            const at = address / 4;
            const values = { id: runtime.HEAP32[at + 7]!, advance: Math.round(runtime.HEAP32[at + 10]! / 1024) / 64, bound: runtime.HEAP32[at + 9]! / 64 };
            advance += runtime._font_kerning(previous, values.id, 1) / 64 + (char === " " && spacing?.interwordSpacing ? spacing.interwordSpacing : values.advance) + (previous ? spacing?.kerning ?? 0 : 0);
            previous = values.id;
            if (char === " " || char === "\t") lastSpace = i;
            const extent = Math.ceil(advance + Math.max(0, values.bound - values.advance));
            if (Math.floor(extent + strokeWidth + 0.5) <= width) continue;
            if (lastSpace >= start) {
                lines.push(chars.slice(start, lastSpace).join(""));
                i = lastSpace; start = i + 1;
            } else if (split && i > start) {
                lines.push(chars.slice(start, i).join(""));
                start = i--;
            } else {
                // An overflowing word stays intact in Normal mode. BreakWord
                // still makes progress when even a single glyph exceeds the width.
                if (split) advance = previous = 0;
                continue;
            }
            advance = previous = 0; lastSpace = -1;
        }
        lines.push(chars.slice(start).join(""));
        return lines;
    } finally { runtime._font_close(); runtime._free(pointer); }
}

export function* renderFontCaptionSpans(bytes: Uint8Array, text: string, width: number, pointsize: number, density: number, strokeWidth: number, signal?: AbortSignal, layout?: { height?: number; wrap: boolean; wordBreak?: "normal" | "breakword"; gravity?: GravityPosition | undefined; stroke?: RgbaColor } & Partial<TextSpacing>): Generator<{ width: number; height: number; lines: number } | { position: number; coverage: Uint8Array; stroke: boolean }, void, void> {
    if (text.length > 65536) throw new Error("font text exceeds layout limit");
    if (bytes.length > 16 * 1024 * 1024) throw new Error("font exceeds memory limit");
    signal?.throwIfAborted();
    const runtime = createFontRuntime({ locateFile: path => path });
    const pointer = runtime._malloc(bytes.length);
    if (!pointer) throw new Error("font exceeds memory limit");
    try {
        runtime.HEAPU8.set(bytes, pointer);
        if (runtime._font_open(pointer, bytes.length, pointsize, density, density)) throw new Error("unable to read font");
        if (layout?.fontEncoding !== undefined && runtime._font_encoding(layout.fontEncoding)) throw new Error("font does not support encoding");
        const metric = runtime._font_metrics() / 4;
        const ascent = runtime.HEAP32[metric]! / 64, descent = runtime.HEAP32[metric + 1]! / 64;
        const lineHeight = ascent - descent + (layout?.interlineSpacing ?? 0);
        const glyph = (char: string, stroke = false) => {
            signal?.throwIfAborted();
            const address = stroke ? runtime._font_stroke(char.codePointAt(0)!, strokeWidth) : runtime._font_glyph(char.codePointAt(0)!);
            if (!address) throw new Error("unable to render font glyph");
            const at = address / 4, values = runtime.HEAP32;
            return { width: values[at]!, height: values[at + 1]!, pitch: values[at + 2]!, bitmap: values[at + 3]!,
                left: values[at + 4]!, top: values[at + 5]!, advance: values[at + 6]! / 64, id: values[at + 7]! };
        };
        const measure = (content: string) => {
            let advance = 0, previous = 0;
            for (const char of content) {
                const values = glyph(char);
                advance += runtime._font_kerning(previous, values.id) / 64 + (char === " " && layout?.interwordSpacing ? layout.interwordSpacing : values.advance) + (previous ? layout?.kerning ?? 0 : 0);
                previous = values.id;
            }
            return advance;
        };
        if (width === 0) {
            for (const line of fontTextLines(text, layout?.direction, undefined, signal)) width = Math.max(width, Math.floor(measure(line) + strokeWidth + 0.5));
            width = Math.max(1, width);
        }
        const logicalLines = layout?.wrap === false ? text.split("\n")
            : wrapFontCaption(bytes, text, width, pointsize, density, strokeWidth, signal, layout === undefined || layout.wordBreak === "breakword", { ...layout, kerning: layout?.kerning ?? 0, interwordSpacing: layout?.interwordSpacing ?? 0, interlineSpacing: layout?.interlineSpacing ?? 0 });
        const lines = fontTextLines(text, layout?.direction, logicalLines, signal);
        // Caption canvases include stroke width per line; baseline spacing does not.
        const height = layout?.height || Math.max(1, Math.floor(lines.length * (lineHeight + (layout?.wrap ? strokeWidth : 0)) + 0.5));
        if (!Number.isSafeInteger(width * height) || width * height > 2 ** 20) throw new Error("font caption exceeds pixel limit");
        yield { width, height, lines: lines.length };
        for (const [row, content] of lines.entries()) {
            const gravity = layout?.gravity;
            const centered = gravity === "center" || gravity === "north" || gravity === "south";
            const right = gravity === "east" || gravity === "northeast" || gravity === "southeast";
            let x = centered ? (width - measure(content)) / 2 : right ? width - measure(content) - (layout?.wrap ? 1 : 0) : 0;
            let baseline = ascent;
            if (gravity === "center" || gravity === "west" || gravity === "east")
                baseline = (height + ascent + descent - (lines.length - 1) * lineHeight) / 2;
            else if (gravity === "south" || gravity === "southwest" || gravity === "southeast") baseline = height + descent - (lines.length - 1) * lineHeight;
            else if (layout?.wrap && (gravity === "north" || gravity === "northwest" || gravity === "northeast")) {
                baseline = 0;
                for (const char of content) baseline = Math.max(baseline, glyph(char).top);
            }
            let previous = 0;
            for (const char of content) {
                const { advance, id } = glyph(char);
                x += runtime._font_kerning(previous, id) / 64 + (previous ? layout?.kerning ?? 0 : 0);
                for (const stroke of layout?.stroke?.a && strokeWidth > 0 ? [false, true] : [false]) {
                    const { width: columns, height: rows, pitch, bitmap, left, top } = glyph(char, stroke);
                    for (let y = 0; y < rows; y++) {
                        const dy = Math.floor(row * lineHeight + baseline) - top + y;
                        if (dy < 0 || dy >= height) continue;
                        const origin = Math.floor(x) + left;
                        for (let column = Math.max(0, -origin); column < Math.min(columns, width - origin); column += 512) {
                            signal?.throwIfAborted();
                            const count = Math.min(512, columns - column, width - origin - column);
                            const coverage = runtime.HEAPU8.slice(bitmap + y * pitch + column, bitmap + y * pitch + column + count);
                            yield { position: (dy * width + origin + column) * 4, coverage, stroke };
                        }
                    }
                }
                x += char === " " && layout?.interwordSpacing ? layout.interwordSpacing : advance; previous = id;
            }
        }

    } finally { runtime._font_close(); runtime._free(pointer); }
}

export function blendFontCaptionSpan(pixels: Float64Array, coverage: Uint8Array, fill: RgbaColor): void {
    for (let i = 0; i < coverage.length; i++) {
        const at = i * 4, alpha = coverage[i]! / 255 * fill.a / 255;
        const behind = pixels[at + 3]! / 255 * (1 - alpha), combined = alpha + behind;
        for (const [channel, value] of [fill.r, fill.g, fill.b].entries())
            pixels[at + channel] = combined ? Math.fround((value * alpha + pixels[at + channel]! * behind) / combined * 257) / 257 : 0;
        pixels[at + 3] = Math.fround(combined * 65535) / 257;
    }
}

export function renderFontCaption(bytes: Uint8Array, text: string, width: number, pointsize: number, density: number, fill: RgbaColor, background: RgbaColor, strokeWidth: number, signal?: AbortSignal, layout?: { height?: number; wrap: boolean; wordBreak?: "normal" | "breakword"; gravity?: GravityPosition | undefined; stroke?: RgbaColor } & Partial<TextSpacing>) {
    let height = 0, lines = 0, pixels = new Float64Array();
    for (const span of renderFontCaptionSpans(bytes, text, width, pointsize, density, strokeWidth, signal, layout)) {
        if ("width" in span) {
            width = span.width; height = span.height; lines = span.lines;
            pixels = new Float64Array(width * height * 4);
            for (let i = 0; i < pixels.length; i += 4) pixels.set([background.r, background.g, background.b, background.a], i);
        } else blendFontCaptionSpan(pixels.subarray(span.position, span.position + span.coverage.length * 4), span.coverage, span.stroke ? layout!.stroke! : fill);
    }
    return { width, height, pixels, lines };
}
