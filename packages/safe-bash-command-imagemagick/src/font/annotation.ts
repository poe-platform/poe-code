import type { GravityPosition, RgbaColor, RgbaImage } from "@poe-code/image-ast/portable";
import type { ConvolveRequest } from "../convolve-kernel.js";
import createFontRuntime from "./runtime.js";

export interface FontAnnotation {
    kerning?: number;
    interwordSpacing?: number;
    interlineSpacing?: number;
    x: number;
    y: number;
    pointsize: number;
    density: number;
    fill: RgbaColor;
    undercolor?: RgbaColor;
    stroke?: RgbaColor;
    strokeWidth?: number;
    gravity?: GravityPosition | undefined;
    antialias?: boolean | undefined;
    affine?: readonly [number, number, number, number, number, number];
}

// Keep glyph coverage bounded independently of the destination canvas, then
// composite each destination span once so overlapping glyphs retain their coverage.
export function* fontAnnotationPixelSteps(image: Pick<RgbaImage, "width" | "height" | "hasAlpha">, text: string, bytes: Uint8Array | undefined, options: FontAnnotation, signal?: AbortSignal): Generator<ConvolveRequest | undefined, void, Uint8Array | undefined> {
    if (!bytes) throw new Error("unable to read font");
    if (bytes.length > 16 * 1024 * 1024) throw new Error("font exceeds memory limit");
    signal?.throwIfAborted();
    const runtime = createFontRuntime({ locateFile: path => path });
    const pointer = runtime._malloc(bytes.length);
    if (!pointer) throw new Error("font exceeds memory limit");
    try {
        runtime.HEAPU8.set(bytes, pointer);
        if (runtime._font_open(pointer, bytes.length, options.pointsize, options.density || 72, options.density || 72)) throw new Error("unable to read font");
        const metric = runtime._font_metrics() / 4;
        const ascent = runtime.HEAP32[metric]! / 64, descent = runtime.HEAP32[metric + 1]! / 64;
        const lineHeight = ascent - descent + (options.interlineSpacing ?? 0), lines = text.split("\n");
        const glyph = (char: string, stroke = false) => {
            signal?.throwIfAborted();
            const address = stroke ? runtime._font_stroke(char.codePointAt(0)!, options.strokeWidth!) : runtime._font_glyph(char.codePointAt(0)!);
            if (!address) throw new Error("unable to render font glyph");
            const at = address / 4, values = runtime.HEAP32;
            return { width: values[at]!, height: values[at + 1]!, pitch: values[at + 2]!, bitmap: values[at + 3]!,
                left: values[at + 4]!, top: values[at + 5]!, advance: options.kerning || options.interwordSpacing ? values[at + 6]! / 64 : Math.round(values[at + 10]! / 1024) / 64, id: values[at + 7]! };
        };
        const [a, b, c, d, tx, ty] = options.affine ?? [1, 0, 0, 1, 0, 0];
        const determinant = a * d - b * c;
        if (!Number.isFinite(determinant)) throw new Error("Drawing requires a finite text transform");
        const gravity = options.gravity;
        const glyphs: { color: RgbaColor; left: number; top: number; width: number; height: number; pitch: number; bitmap: Uint8Array; firstX: number; lastX: number; firstY: number; lastY: number }[] = [];
        const backgrounds: { x: number; y: number; width: number }[] = [];
        let glyphBytes = 0;
        for (const [row, content] of lines.entries()) {
            runtime._font_transform(1, 0, 0, 1, 0, 0, 0);
            let width = 0, previous = 0, previousSpace = false;
            for (const char of content) {
                const values = glyph(char);
                width += runtime._font_kerning(previous, values.id, options.kerning || options.interwordSpacing ? 0 : 1) / 64 + (previous ? options.kerning ?? 0 : 0)
                    + (options.interwordSpacing && !char.trim() && !previousSpace ? options.interwordSpacing : values.advance);
                previousSpace = !char.trim();
                previous = values.id;
            }
            const advance = width;
            width = Math.ceil(width);
            const centered = gravity === "center" || gravity === "north" || gravity === "south";
            const right = gravity === "east" || gravity === "northeast" || gravity === "southeast";
            let x = centered ? (image.width - width) / 2 + options.x : right ? image.width - width - options.x - 1 : options.x;
            let baseline = gravity === undefined ? options.y : ascent + options.y;
            if (gravity === "center" || gravity === "west" || gravity === "east") baseline = (image.height + ascent + descent - (lines.length - 1) * lineHeight) / 2 + options.y;
            else if (gravity === "south" || gravity === "southwest" || gravity === "southeast") baseline = image.height + descent - (lines.length - 1) * lineHeight - options.y;
            baseline += row * lineHeight;
            if (options.undercolor?.a && content.length) backgrounds.push({ x, y: baseline - ascent, width: advance });
            previous = 0; previousSpace = false;
            const originX = a * x + c * baseline + tx, originY = b * x + d * baseline + ty;
            x = 0;
            for (const char of content) {
                runtime._font_transform(1, 0, 0, 1, 0, 0, 0);
                const measured = glyph(char);
                x += runtime._font_kerning(previous, measured.id, options.kerning || options.interwordSpacing ? 0 : 1) / 64 + (previous ? options.kerning ?? 0 : 0);
                runtime._font_transform(a, b, c, d, x, 0, Number(options.antialias === false));
                for (const stroke of options.stroke?.a && (options.strokeWidth ?? 0) > 0 ? [false, true] : [false]) {
                    const values = glyph(char, stroke);
                    const left = Math.ceil(originX - 0.5) + values.left, top = Math.ceil(originY - 0.5) - values.top;
                    const firstX = Math.max(0, left), lastX = Math.min(image.width, left + values.width);
                    const firstY = Math.max(0, top), lastY = Math.min(image.height, top + values.height);
                    if (firstX < lastX && firstY < lastY) {
                        glyphBytes += values.height * values.pitch;
                        if (glyphBytes > 2 ** 20 || glyphs.length >= 65536) throw new Error("font annotation exceeds pixel limit");
                        glyphs.push({ color: stroke ? options.stroke! : options.fill, left, top, width: values.width, height: values.height, pitch: values.pitch,
                            bitmap: runtime.HEAPU8.slice(values.bitmap, values.bitmap + values.height * values.pitch), firstX, lastX, firstY, lastY });
                    }
                }
                x += options.interwordSpacing && !char.trim() && !previousSpace ? options.interwordSpacing : measured.advance;
                previous = measured.id; previousSpace = !char.trim();
            }
        }
        for (let dy = 0; dy < image.height; dy++) for (let dx = 0; dx < image.width; dx += 512) {
            yield;
            const length = Math.min(512, image.width - dx) * 4, position = (dy * image.width + dx) * 4;
            const working = yield { kind: "read", evaluate: true, position, length };
            const samples = working?.length ? new Float64Array(working.slice().buffer)
                : Float64Array.from(new Uint16Array((yield { kind: "read", highDepth: true, position, length })!.slice().buffer), value => value / 257);
            const paint = (pixel: number, color: RgbaColor, coverage: number) => {
                const alpha = coverage * color.a / 255;
                if (alpha === 0) return;
                const at = pixel * 4, behind = (image.hasAlpha ? samples[at + 3]! / 255 : 1) * (1 - alpha), combined = alpha + behind;
                for (const [channel, value] of [color.r, color.g, color.b].entries())
                    samples[at + channel] = Math.fround((value * alpha + samples[at + channel]! * behind) / combined * 257) / 257;
                samples[at + 3] = Math.fround(combined * 65535) / 257;
            };
            for (const box of backgrounds) for (let pixel = 0; pixel < length / 4; pixel++) {
                const x = dx + pixel - tx, y = dy - ty;
                const localX = (d * x - c * y) / determinant - box.x;
                const localY = (a * y - b * x) / determinant - box.y;
                const distance = Math.hypot(Math.max(0, -localX, localX - box.width), Math.max(0, -localY, localY - ascent + descent));
                paint(pixel, options.undercolor!, Math.max(0, 1 - distance) ** 2);
            }
            for (const values of glyphs) {
                if (dy < values.firstY || dy >= values.lastY || dx >= values.lastX || dx + length / 4 <= values.firstX) continue;
                for (let pixel = Math.max(0, values.firstX - dx); pixel < Math.min(length / 4, values.lastX - dx); pixel++) {
                    const gx = dx + pixel - values.left, gy = dy - values.top;
                    const coverage = values.bitmap[gy * values.pitch + gx]!;
                    paint(pixel, values.color, options.antialias === false ? coverage >= 128 ? 1 : 0 : coverage / 255);
                }
            }
            yield { kind: "write", evaluate: true, position, data: new Uint8Array(samples.buffer) };
            yield { kind: "write", highDepth: true, position, data: new Uint8Array(Uint16Array.from(samples, value => Math.max(0, Math.min(65535, Math.round(value * 257)))).buffer) };
        }
    } finally { runtime._font_close(); runtime._free(pointer); }
}
