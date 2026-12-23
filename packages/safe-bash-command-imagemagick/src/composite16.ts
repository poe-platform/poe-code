import { magickInput, type MagickFormatContext } from "./stored-stack.js";
import { warpPixelSteps, type VirtualPixelMethod } from "./warp-kernel.js";
import { saliencyCompositeSteps } from "./saliency-compose.js";
import { distortCompositeSteps } from "./distort-compose.js";
import { blurCompositeSteps } from "./blur-compose.js";
import { seamlessCompositeSteps } from "./seamless-compose.js";
import type { RgbaImage, StoredRgbaImage } from "@poe-code/image-ast/portable";
import { rgbToCmyk } from "./colorspace-cmyk.js";
import type { ConvolveRequest } from "./convolve-kernel.js";
import { compositePixelsSteps, magickCompositeMode } from "./composite-pixels.js";

type Raster = Pick<RgbaImage, "width" | "height" | "hasAlpha" | "evaluateSamples" | "data16" | "space" | "hueSamples" | "backgroundColor"> & Partial<Pick<StoredRgbaImage, "storedEvaluateSamples" | "storedData16" | "storedHueSamples">> & { [magickInput]?: MagickFormatContext; virtualPixel?: VirtualPixelMethod | undefined };

// Use the shared compose formulas on bounded spans, retaining working samples and all 16 source bits.
// Meta planes take alpha from their parent images, supplied as raster sources 2 and 3.
export function* composite16PixelSteps(base: Raster, overlay: Raster, left: number, top: number, mode: string,
    args?: string, tile = false, fuzz = 0, clipToOverlay = false, alphaSources?: readonly [Raster, Raster], copyChannels = false, channels?: readonly boolean[], range?: readonly [number, number], clamp?: string, sync?: string, mask?: Raster): Generator<ConvolveRequest | undefined, void, Uint8Array | undefined> {
    const highDepth = !!(base.data16 || overlay.data16 || base.storedData16 || overlay.storedData16);
    const baseHue = base.space !== "cmyk" && (!!base.hueSamples || base.storedHueSamples !== undefined);
    const overlayHue = baseHue && (!!overlay.hueSamples || overlay.storedHueSamples !== undefined);
    const baseEvaluate = !!base.evaluateSamples || base.storedEvaluateSamples !== undefined;
    const overlayEvaluate = !!overlay.evaluateSamples || overlay.storedEvaluateSamples !== undefined;
    left = Math.round(left);
    top = Math.round(top);
    const { name } = magickCompositeMode(mode);
    // A third image masks one composed canvas; compose:tile does not repeat it.
    if (mask) tile = false;
    const interpolation = base[magickInput]?.interpolation ?? "bilinear";
    // Skip displacement sampling and clearing when the map misses the canvas.
    const outsideCanvas = !tile
        && (left + overlay.width <= 0 || top + overlay.height <= 0 || left >= base.width || top >= base.height);
    if (name === "seamlessblend") {
        yield* seamlessCompositeSteps(base, overlay, left, top, args, tile, channels);
        return;
    }
    if (name === "saliencyblend") {
        yield* saliencyCompositeSteps(base, overlay, left, top, args, channels);
        return;
    }
    if (name === "blur" && args !== undefined) {
        yield* blurCompositeSteps(base, overlay, left, top, args, tile, channels);
        return;
    }
    if (name === "distort" && !outsideCanvas) {
        yield* distortCompositeSteps(base, overlay, left, top, args, tile, interpolation);
        return;
    }
    const scales = name === "displace" && args !== undefined
        ? args.toLowerCase().replaceAll(",", "x").split("x").map(value => Number.parseFloat(value)) : [];
    let scaleX = scales[0] ?? (overlay.width - 1) / 2;
    let scaleY = scales[1] ?? scales[0] ?? (overlay.height - 1) / 2;
    if (name === "displace" && args?.includes("%")) {
        const relative = args.includes("!") ? base : overlay;
        // Native scales each supplied axis by half its extent, then copies X
        // into an omitted Y. The ! flag measures percentages against the base.
        scaleX *= (relative.width - 1) / 200;
        scaleY = scales[1] === undefined ? scaleX : scaleY * (relative.height - 1) / 200;
    }
    const displace = name === "displace" && !outsideCanvas;
    // ImageMagick 7.1.2-35 packs left-clipped map samples at the start of its
    // intermediate canvas, then composites that canvas at the original offset.
    const clippedColumns = displace && !tile ? Math.max(0, -left) : 0;
    const sourceWidth = clippedColumns ? Math.min(overlay.width - clippedColumns, base.width) : overlay.width;
    const clippedCopy = !tile && name === "copy"
        && (left < 0 || top < 0 || left + overlay.width > base.width || top + overlay.height > base.height);
    const maskDestination = ["dstin", "destin", "srcin", "in", "srcout", "out", "dstatop", "destatop"].includes(name);
    const extendSource = !clipToOverlay && (maskDestination || ["clear", "src", "source"].includes(name));
    for (let y = Math.floor((range?.[0] ?? 0) / base.width); y < Math.ceil((range?.[1] ?? base.width * base.height) / base.width); y++) for (let x = Math.max(0, (range?.[0] ?? 0) - y * base.width); x < Math.min(base.width, (range?.[1] ?? base.width * base.height) - y * base.width);) {
        yield;
        const sourceX = tile ? x % overlay.width : Math.max(0, Math.min(overlay.width - 1, x - left + clippedColumns));
        const sourceY = tile ? y % overlay.height : Math.max(0, Math.min(overlay.height - 1, y - top));
        const outsideX = !tile && (x < left || x >= left + sourceWidth);
        const outside = outsideX || (!tile && (y < top || y >= top + overlay.height));
        // Four Float64 channels must fit the 16 KiB storage transfer limit.
        const count = Math.min(512, (range?.[1] ?? base.width * base.height) - (y * base.width + x), base.width - x, outsideX ? x < left ? left - x : base.width - x : sourceWidth + clippedColumns - sourceX);
        const position = (y * base.width + x) * 4;
        const bytes = (yield { kind: "read", highDepth: true, hue: baseHue, evaluate: !baseHue && baseEvaluate, position, length: count * 4 })!;
        const samples = baseHue ? new Float64Array(bytes.slice().buffer).map(value => value * 255) : baseEvaluate ? new Float64Array(bytes.slice().buffer) : Float64Array.from(new Uint16Array(bytes.slice().buffer), value => value / 257);
        const original = mask ? samples.slice() : undefined;
        let inks: Float64Array | undefined;
        if (copyChannels && base.space === "cmyk") {
            const bytes = (yield { kind: "read", hue: true, position, length: count * 4 })!;
            inks = bytes.length ? new Float64Array(bytes.slice().buffer) : new Float64Array(count * 4);
            for (let i = 0; i < samples.length; i += 4) {
                if (!bytes.length) inks.set(rgbToCmyk(samples[i]! / 255, samples[i + 1]! / 255, samples[i + 2]! / 255), i);
                for (let c = 0; c < 3; c++) samples[i + c] = inks[i + c]! * 255;
            }
        }
        if (alphaSources) {
            const evaluate = !!alphaSources[0].evaluateSamples || alphaSources[0].storedEvaluateSamples !== undefined;
            const bytes = (yield { kind: "read", image: 2, highDepth: true, evaluate, position, length: count * 4 })!;
            const alpha = evaluate ? new Float64Array(bytes.slice().buffer) : new Uint16Array(bytes.slice().buffer);
            for (let i = 3; i < samples.length; i += 4) samples[i] = alpha[i]! / (evaluate ? 1 : 257);
        }
        if (outside && displace && x >= left && y >= top && y < top + base.height) {
            // Native places a destination-sized black canvas at the map offset.
            for (let i = 0; i < samples.length; i++)
                if (x + Math.floor(i / 4) < left + base.width && (!channels || channels[i % 4]))
                    samples[i] = i % 4 === 3 && !base.hasAlpha ? 255 : 0;
        } else if (outside && maskDestination && !tile && !clipToOverlay) {
            // Undefined source alpha leaves the destination alpha channel untouched.
            if (base.hasAlpha && overlay.hasAlpha && (!channels || channels[3])) for (let i = 3; i < samples.length; i += 4) samples[i] = 0;
        } else if (!outside || extendSource) {
            const sourceBytes = (yield { kind: "read", highDepth: true, hue: overlayHue, evaluate: !overlayHue && overlayEvaluate, image: 1,
                position: (sourceY * overlay.width + sourceX) * 4, length: outsideX ? 4 : count * 4 })!;
            const sourceSamples = overlayHue ? new Float64Array(sourceBytes.slice().buffer).map(value => value * 255) : overlayEvaluate ? new Float64Array(sourceBytes.slice().buffer) : Float64Array.from(new Uint16Array(sourceBytes.slice().buffer), value => value / 257);
            if (alphaSources) {
                const evaluate = !!alphaSources[1].evaluateSamples || alphaSources[1].storedEvaluateSamples !== undefined;
                const bytes = (yield { kind: "read", image: 3, highDepth: true, evaluate,
                    position: (sourceY * overlay.width + sourceX) * 4, length: outsideX ? 4 : count * 4 })!;
                const alpha = evaluate ? new Float64Array(bytes.slice().buffer) : new Uint16Array(bytes.slice().buffer);
                for (let i = 3; i < sourceSamples.length; i += 4) sourceSamples[i] = alpha[i]! / (evaluate ? 1 : 257);
            }
            let sourceInks: Float64Array | undefined;
            if (copyChannels && overlay.space === "cmyk") {
                const bytes = (yield { kind: "read", hue: true, image: 1,
                    position: (sourceY * overlay.width + sourceX) * 4, length: outsideX ? 4 : count * 4 })!;
                sourceInks = bytes.length ? new Float64Array(bytes.slice().buffer) : new Float64Array(sourceSamples.length);
                for (let i = 0; i < sourceSamples.length; i += 4) {
                    if (!bytes.length) sourceInks.set(rgbToCmyk(sourceSamples[i]! / 255, sourceSamples[i + 1]! / 255, sourceSamples[i + 2]! / 255), i);
                    for (let c = 0; c < 3; c++) sourceSamples[i + c] = sourceInks[i + c]! * 255;
                }
            }
            if (inks && (!channels || channels[4])) {
                const destination = new Float64Array(samples.length), source = new Float64Array(samples.length);
                for (let i = 0; i < samples.length; i += 4) {
                    const j = outsideX ? 0 : i;
                    destination[i] = inks[i + 3]! * 255;
                    destination[i + 3] = base.hasAlpha ? samples[i + 3]! : 255;
                    source[i] = (sourceInks?.[j + 3] ?? 0) * 255;
                    source[i + 3] = overlay.hasAlpha ? sourceSamples[j + 3]! : 255;
                }
                const result = new Float64Array(samples.length);
                // Black is an independent ink channel; RGB sources supply zero, including for Copy.
                yield* compositePixelsSteps({ ...base, width: count, height: 1, data: destination },
                    { ...overlay, width: count, height: 1, data: source }, result, mode, 0, 0, args, fuzz, clipToOverlay, clamp, sync);
                for (let i = 0; i < samples.length; i += 4) inks[i + 3] = result[i]! / 255;
            }
            // Native Copy premultiplies RGB when the source crosses the canvas boundary.
            if (clippedCopy) for (let i = 0; i < sourceSamples.length; i += 4)
                for (let c = 0; c < 3; c++) sourceSamples[i + c]! *= sourceSamples[i + 3]! / 255;
            const dst = { ...base, hasAlpha: alphaSources?.[0].hasAlpha ?? base.hasAlpha, width: count, height: 1, data: samples };
            const src = { ...overlay, hasAlpha: alphaSources?.[1].hasAlpha ?? overlay.hasAlpha, width: count, height: 1, data: new Float64Array(count * 4) };
            for (let i = 0; i < src.data.length; i++) src.data[i] = sourceSamples[outsideX ? i % 4 : i]!;
            const result = new Float64Array(count * 4);
            if (displace) {
                const sampler = warpPixelSteps(base, {
                    width: count, height: 1, hasAlpha: base.hasAlpha, interpolation,
                    map(i) {
                        // Q16's midpoint is 32768, so white is slightly below a full positive shift.
                        return [x + i + clippedColumns + scaleX * (src.data[i * 4]! * 257 - 32768) / 32768,
                            y + scaleY * (src.data[i * 4 + 1]! * 257 - 32768) / 32768];
                    },
                }, base.backgroundColor ?? { r: 255, g: 255, b: 255, a: 255 }, base.virtualPixel ?? "edge");
                let input: Uint8Array | undefined;
                for (;;) {
                    const next = sampler.next(input);
                    if (next.done) break;
                    const request = next.value;
                    if (request?.kind !== "write") { input = yield request; continue; }
                    if (request.evaluate) result.set(new Float64Array(request.data.buffer, request.data.byteOffset, request.data.byteLength / 8));
                }
                if (src.hasAlpha) for (let i = 3; i < result.length; i += 4) result[i]! *= src.data[i]! / 255;
            } else if (name === "intensity" && tile && (x - sourceX + overlay.width > base.width || y - sourceY + overlay.height > base.height)) {
                // Native Intensity falls back to source RGB and opaque alpha for clipped tiles.
                result.set(src.data);
                for (let i = 3; i < result.length; i += 4)
                    result[i] = 255;
            } else {
                yield* compositePixelsSteps(dst, src, result, mode, 0, 0, args, fuzz, clipToOverlay, clamp, sync);
            }
            for (let i = 0; i < samples.length; i++)
                if (!channels || channels[i % 4]) samples[i] = Math.fround(result[i]! * 257) / 257;
        }
        if (mask) {
            // The third image replaces alpha on the composed canvas at its origin.
            // Blend goes straight Over the original; other modes first composite
            // Over a destination clone. All intermediate pixels stay in this span.
            const masked = y < mask.height ? Math.max(0, Math.min(count, mask.width - x)) : 0;
            if (masked) {
                const evaluate = !!mask.evaluateSamples || mask.storedEvaluateSamples !== undefined;
                const bytes = (yield { kind: "read", image: 2, highDepth: true, evaluate,
                    position: (y * mask.width + x) * 4, length: masked * 4 })!;
                const pixels = evaluate ? new Float64Array(bytes.slice().buffer)
                    : Float64Array.from(new Uint16Array(bytes.slice().buffer), value => value / 257);
                yield* compositePixelsSteps({ width: count, height: 1, hasAlpha: true, data: samples },
                    { width: masked, height: 1, hasAlpha: mask.hasAlpha, data: pixels }, samples, "CopyAlpha", 0, 0);
            }
            const destination = { width: count, height: 1, hasAlpha: base.hasAlpha, data: original! };
            const result = new Float64Array(samples.length);
            for (let pass = 0; pass < (name === "blend" ? 1 : 2); pass++) {
                for (let i = 0; i < samples.length; i++) samples[i] = Math.fround(samples[i]! * 257) / 257;
                yield* compositePixelsSteps(destination, { width: count, height: 1, hasAlpha: true, data: samples }, result, "Over", 0, 0);
                samples.set(result);
            }
            for (let i = 0; i < samples.length; i++) samples[i] = Math.fround(samples[i]! * 257) / 257;
        }
        if (inks) {
            for (let i = 0; i < samples.length; i += 4) for (let c = 0; c < 3; c++) {
                inks[i + c] = samples[i + c]! / 255;
                samples[i + c] = Math.fround((1 - inks[i + c]!) * (1 - inks[i + 3]!) * 65535) / 257;
            }
            yield { kind: "write", hue: true, position, data: new Uint8Array(inks.buffer) };
        } else if (base.space === "b-w" || base.space === "grey16") {
            // Gray has one color channel, including when a colored layer is composited onto it.
            for (let i = 0; i < samples.length; i += 4) samples[i + 1] = samples[i + 2] = samples[i]!;
        }
        // Keep working colors and alpha in sync with the composited raster.
        if (baseHue) yield { kind: "write", hue: true, position, data: new Uint8Array(samples.map(value => value / 255).buffer) };
        yield { kind: "write", evaluate: true, position, data: new Uint8Array(samples.buffer) };
        const data = highDepth
            ? Uint16Array.from(samples, value => Math.round(Math.max(0, Math.min(65535, value * 257))))
            : Uint8Array.from(samples, value => Math.round(Math.max(0, Math.min(255, value))));
        yield { kind: "write", highDepth, position, data: new Uint8Array(data.buffer) };
        x += count;
    }
}
