import type { GravityPosition, RgbaColor, RgbaImage } from "@poe-code/image-ast/portable";
import type { ConvolveRequest } from "../convolve-kernel.js";
import { fontTextLines, type TextDirection } from "./direction.js";
import createFontRuntime from "./runtime.js";

export interface FontAnnotation {
    fontEncoding?: number;
    direction?: TextDirection;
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
    annotationTransform?: readonly [number, number, number, number];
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
        if (options.fontEncoding !== undefined && runtime._font_encoding(options.fontEncoding)) throw new Error("font does not support encoding");
        const metric = runtime._font_metrics() / 4;
        const ascent = runtime.HEAP32[metric]! / 64, descent = runtime.HEAP32[metric + 1]! / 64;
        const lineHeight = ascent - descent + (options.interlineSpacing ?? 0), lines = fontTextLines(text, options.direction, undefined, signal);
        const glyph = (char: string, stroke = false) => {
            signal?.throwIfAborted();
            const address = stroke ? runtime._font_stroke(char.codePointAt(0)!, options.strokeWidth!) : runtime._font_glyph(char.codePointAt(0)!);
            if (!address) throw new Error("unable to render font glyph");
            const at = address / 4, values = runtime.HEAP32;
            return { width: values[at]!, height: values[at + 1]!, pitch: values[at + 2]!, bitmap: values[at + 3]!,
                left: values[at + 4]!, top: values[at + 5]!, advance: Math.round(values[at + 10]! / 1024) / 64, id: values[at + 7]!, boundsTop: values[at + 11]! / 64 };
        };
        const [a, b, c, d] = options.annotationTransform ?? options.affine ?? [1, 0, 0, 1];
        const [, , , , tx, ty] = options.affine ?? [1, 0, 0, 1, 0, 0];
        const determinant = a * d - b * c;
        if (!Number.isFinite(determinant)) throw new Error("Drawing requires a finite text transform");
        const gravity = options.gravity;
        const glyphs: { color: RgbaColor; left: number; top: number; width: number; height: number; pitch: number; bitmap: Uint8Array; firstX: number; lastX: number; firstY: number; lastY: number }[] = [];
        const backgrounds: { x: number; y: number; width: number }[] = [];
        let glyphBytes = 0, previousAdvance = 0, previousBoundsTop = 0;
        for (const [row, content] of lines.entries()) {
            if (!content.length) continue;
            runtime._font_transform(1, 0, 0, 1, 0, 0, 0);
            // ImageMagick seeds its unscaled outline bounds with these font metrics.
            let width = 0, boundsTop = (ascent + descent) / 64, previous = 0, previousSpace = false;
            for (const char of content) {
                const values = glyph(char);
                boundsTop = Math.max(boundsTop, values.boundsTop);
                width += runtime._font_kerning(previous, values.id, 1) / 64 + (previous ? options.kerning ?? 0 : 0)
                    + (options.interwordSpacing && !char.trim() && !previousSpace ? options.interwordSpacing : values.advance);
                previousSpace = !char.trim();
                previous = values.id;
            }
            const advance = width, currentBoundsTop = boundsTop;
            // Native northwest annotation reuses the preceding line's metrics.
            const reuseMetrics = options.annotationTransform && gravity === "northwest" && previousAdvance !== 0;
            if (reuseMetrics) boundsTop = previousBoundsTop;
            width = Math.ceil(width);
            const centered = gravity === "center" || gravity === "north" || gravity === "south";
            const right = gravity === "east" || gravity === "northeast" || gravity === "southeast";
            const middle = gravity === "center" || gravity === "west" || gravity === "east";
            const bottom = gravity === "south" || gravity === "southwest" || gravity === "southeast";
            const top = gravity !== undefined && !middle && !bottom;
            const blockHeight = (lines.length - 1) * lineHeight;
            const localX = centered ? -width / 2 : right ? -width : 0;
            const localY = row * lineHeight + (middle ? (ascent + descent - blockHeight) / 2
                : bottom ? -blockHeight : top ? ascent : 0);
            const anchorX = centered ? image.width / 2 + options.x : right ? image.width - options.x - 1 : options.x;
            const anchorY = middle ? image.height / 2 + options.y : bottom ? image.height + descent - options.y : options.y;
            let originX: number, originY: number;
            if (options.annotationTransform) {
                // Gravity anchors stay in image space; only the text's metric offsets rotate.
                originX = anchorX + a * localX + c * (localY + (top ? descent : gravity === "south" ? blockHeight / 2 : 0));
                originY = anchorY + b * localX + d * localY + (top ? boundsTop - ascent : 0);
            } else {
                originX = a * (anchorX + localX) + c * (anchorY + localY) + tx;
                originY = b * (anchorX + localX) + d * (anchorY + localY) + ty;
            }
            // Native rectangle coordinates use six significant digits.
            if (options.undercolor?.a) backgrounds.push({ x: originX, y: originY, width: Number((reuseMetrics ? previousAdvance : advance).toPrecision(6)) });
            previousAdvance = advance; previousBoundsTop = currentBoundsTop;
            previous = 0; previousSpace = false;
            let x = 0;
            for (const char of content) {
                runtime._font_transform(1, 0, 0, 1, 0, 0, 0);
                const measured = glyph(char);
                x += runtime._font_kerning(previous, measured.id, 1) / 64 + (previous ? options.kerning ?? 0 : 0);
                runtime._font_transform(a, b, c, d, x, 0, Number(options.antialias === false));
                for (const stroke of options.stroke?.a && (options.strokeWidth ?? 0) > 0 ? [false, true] : [false]) {
                    const values = glyph(char, stroke);
                    const left = Math.ceil(originX + values.left - 0.5), top = Math.ceil(originY - values.top - 0.5);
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
            for (const box of backgrounds) {
                const corners = [[0, -ascent], [box.width, -ascent], [box.width, lineHeight - ascent], [0, lineHeight - ascent]]
                    .map(([x, y]) => [a * x! + c * y!, b * x! + d * y!] as const);
                if (dy < box.y + Math.min(...corners.map(point => point[1])) - 1
                    || dy > box.y + Math.max(...corners.map(point => point[1])) + 1) continue;
                const first = Math.max(0, Math.ceil(box.x + Math.min(...corners.map(point => point[0])) - 1) - dx);
                const last = Math.min(length / 4, Math.floor(box.x + Math.max(...corners.map(point => point[0])) + 1) - dx + 1);
                for (let pixel = first; pixel < last; pixel++) {
                    const x = dx + pixel - box.x, y = dy - box.y;
                    const localX = (d * x - c * y) / determinant;
                    const localY = (a * y - b * x) / determinant + ascent;
                    let distance = 0;
                    if (localX < 0 || localX > box.width || localY < 0 || localY > lineHeight) {
                        distance = Infinity;
                        for (const [edge, start] of corners.entries()) {
                            const end = corners[(edge + 1) % 4]!, vx = end[0] - start[0], vy = end[1] - start[1];
                            const t = Math.max(0, Math.min(1, ((x - start[0]) * vx + (y - start[1]) * vy) / (vx * vx + vy * vy || 1)));
                            distance = Math.min(distance, Math.hypot(x - start[0] - t * vx, y - start[1] - t * vy));
                        }
                    }
                    paint(pixel, options.undercolor!, Math.max(0, 1 - distance) ** 2);
                }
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
