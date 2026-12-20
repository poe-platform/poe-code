import type { RgbaImage, StoredRgbaImage } from "@poe-code/image-ast/portable";
import type { ConvolveRequest } from "./convolve-kernel.js";
import { rgbToCmyk } from "./colorspace-cmyk.js";
import { regionContains, type Region } from "./region.js";
import { matchesAlphaFloodfill } from "./floodfill.js";
import { magickInput, type MagickFormatContext } from "./stored-stack.js";

type Frame = Pick<RgbaImage | StoredRgbaImage, "width" | "height" | "virtualCanvas" | "hasAlpha"> & Partial<Pick<RgbaImage, "space">>;

// Compare the original frames, never the cropped output of the previous step.
export function* compareLayerBounds(previous: Frame, current: Frame, fuzz: number, method: string, canvas?: Frame & { [magickInput]?: MagickFormatContext }): Generator<
    { image: 0 | 1; position: number; length: number; hue?: boolean } | undefined,
    { left: number; top: number; width: number; height: number } | undefined,
    Uint8Array | Uint16Array | Float64Array | undefined
> {
    const mask = canvas?.[magickInput]?.channelMask;
    const channels = mask?.default ? undefined : mask;
    // The native comparison canvas starts transparent. Without alpha updates,
    // every copied frame stays transparent and cannot change its visible pixels.
    if (channels && !channels.a) return;
    let left = current.width, top = current.height, right = -1, bottom = -1;
    const dx = (current.virtualCanvas?.x ?? 0) - (previous.virtualCanvas?.x ?? 0);
    const dy = (current.virtualCanvas?.y ?? 0) - (previous.virtualCanvas?.y ?? 0);
    const offsetX = current.virtualCanvas?.x ?? 0, offsetY = current.virtualCanvas?.y ?? 0;
    const startX = canvas ? Math.max(0, -offsetX) : 0, startY = canvas ? Math.max(0, -offsetY) : 0;
    const endX = canvas ? Math.min(current.width, (canvas.virtualCanvas?.width || canvas.width) - offsetX) : current.width;
    const endY = canvas ? Math.min(current.height, (canvas.virtualCanvas?.height || canvas.height) - offsetY) : current.height;
    if (endX <= startX || endY <= startY) return;
    for (let y = startY; y < endY; y++) {
        for (let x = startX; x < endX; x += 512) {
            yield;
            const count = Math.min(512, endX - x);
            const data = (yield { image: 1, position: (y * current.width + x) * 4, length: count * 4 })!;
            const start = Math.max(0, x + dx), end = Math.min(previous.width, x + dx + count), py = y + dy;
            const prior = py >= 0 && py < previous.height && end > start
                ? (yield { image: 0, position: (py * previous.width + start) * 4, length: (end - start) * 4 })! : undefined;
            const scale = data instanceof Uint16Array ? 257 : 1;
            const priorScale = prior instanceof Uint16Array ? 257 : 1;
            const inks = current.space === "cmyk"
                ? yield { image: 1, position: (y * current.width + x) * 4, length: count * 4, hue: true } : undefined;
            const priorInks = previous.space === "cmyk" && prior
                ? yield { image: 0, position: (py * previous.width + start) * 4, length: (end - start) * 4, hue: true } : undefined;
            for (let pixel = 0; pixel < count; pixel++) {
                const i = pixel * 4, px = x + pixel + dx, j = (px - start) * 4;
                const inside = prior && px >= start && px < end;
                const alpha = current.hasAlpha ? data[i + 3]! / scale : 255;
                const priorAlpha = inside ? previous.hasAlpha ? prior[j + 3]! / priorScale : 255 : 0;
                if (method === "compareclear") {
                    if (!inside || priorAlpha < 127.5 || alpha >= 127.5) continue;
                } else {
                    if (method === "compareoverlay" && alpha < 127.5) continue;
                    if (current.space === "cmyk" || previous.space === "cmyk") {
                        const color = current.space === "cmyk"
                            ? inks?.length ? inks.subarray(i, i + 4) : rgbToCmyk(data[i]! / scale / 255, data[i + 1]! / scale / 255, data[i + 2]! / scale / 255)
                            : [data[i]! / scale / 255, data[i + 1]! / scale / 255, data[i + 2]! / scale / 255, 0];
                        const before = !inside ? [0, 0, 0, 0] : previous.space === "cmyk"
                            ? priorInks?.length ? priorInks.subarray(j, j + 4) : rgbToCmyk(prior[j]! / priorScale / 255, prior[j + 1]! / priorScale / 255, prior[j + 2]! / priorScale / 255)
                            : [prior[j]! / priorScale / 255, prior[j + 1]! / priorScale / 255, prior[j + 2]! / priorScale / 255, 0];
                        let weight = alpha * priorAlpha;
                        let distance = (alpha - priorAlpha) ** 2;
                        if (previous.space === "cmyk") {
                            if (channels?.k !== false) distance += (color[3]! - before[3]!) ** 2 * weight;
                            weight *= (1 - color[3]!) * (1 - before[3]!);
                        }
                        if (channels?.r !== false) distance += (color[0]! - before[0]!) ** 2 * weight / 3;
                        if (channels?.g !== false) distance += (color[1]! - before[1]!) ** 2 * weight / 3;
                        if (channels?.b !== false) distance += (color[2]! - before[2]!) ** 2 * weight / 3;
                        if (distance <= 2 * fuzz ** 2) continue;
                    } else if (matchesAlphaFloodfill(
                        channels?.r === false ? 0 : data[i]! / scale,
                        channels?.g === false ? 0 : data[i + 1]! / scale,
                        channels?.b === false ? 0 : data[i + 2]! / scale, alpha,
                        inside && channels?.r !== false ? prior[j]! / priorScale : 0,
                        inside && channels?.g !== false ? prior[j + 1]! / priorScale : 0,
                        inside && channels?.b !== false ? prior[j + 2]! / priorScale : 0, priorAlpha, fuzz)) continue;
                }
                left = Math.min(left, x + pixel); right = Math.max(right, x + pixel);
                top = Math.min(top, y); bottom = y;
            }
        }
    }
    if (right >= left) return { left, top, width: right - left + 1, height: bottom - top + 1 };
}

// Decide in playback order so consecutive Previous frames share their restored canvas.
export function* shouldRestorePrevious(restored: Frame, previous: Frame, current: Frame, fuzz: number): Generator<
    { image: 0 | 1 | 2; position: number; length: number; hue?: boolean } | undefined,
    boolean,
    Uint8Array | Uint16Array | Float64Array | undefined
> {
    const area = yield* compareLayerBounds(previous, current, fuzz, "compareany");
    if (!area || area.width * area.height <= 1) return false;
    // A transparent patch cannot erase opaque pixels from the restored canvas.
    for (const method of current.hasAlpha ? ["compareany", "compareclear"] : ["compareany"]) {
        const returning = compareLayerBounds(restored, current, method === "compareclear" ? 0 : fuzz, method);
        let next = returning.next();
        while (!next.done) {
            const request = next.value;
            next = returning.next(yield request ? { ...request, image: request.image === 0 ? 2 : 1 } : undefined);
        }
        if (method === "compareany") {
            if (next.value && next.value.width * next.value.height >= area.width * area.height) return false;
        } else if (next.value) return false;
    }
    // The intervening display must also be drawable over the restored canvas.
    // Otherwise its transparent pixels retain an opaque base until disposal.
    if (previous.hasAlpha) {
        const clearing = compareLayerBounds(restored, previous, 0, "compareclear");
        let next = clearing.next();
        while (!next.done) {
            const request = next.value;
            next = clearing.next(yield request ? { ...request, image: request.image === 0 ? 2 : 0 } : undefined);
        }
        if (next.value) return false;
    }
    return true;
}

// Clear the preceding patch before comparing the next displayed canvas. Include
// its visible update in the clearing rectangle; transparent pixels were cleared
// by the earlier disposal and do not enlarge the patch that needs drawing.
export function* backgroundFrameBounds(restored: Frame, previous: Frame, current: Frame, fuzz: number): Generator<
    { image: 0 | 1 | 2; position: number; length: number; hue?: boolean } | undefined,
    { area: { left: number; top: number; width: number; height: number } | undefined; previousArea: { left: number; top: number; width: number; height: number } } | undefined,
    Uint8Array | Uint16Array | Float64Array | undefined
> {
    const clear = yield* compareLayerBounds(previous, current, 0, "compareclear");
    if (!clear) return;
    const update = compareLayerBounds(restored, previous, fuzz, "compareoverlay");
    let next = update.next();
    while (!next.done) {
        const request = next.value;
        next = update.next(yield request ? { ...request, image: request.image === 0 ? 2 : 0 } : undefined);
    }
    // A repeated display still needs a patch to clear disappearing pixels.
    const change = next.value ?? clear;
    const left = Math.min(clear.left, change.left), top = Math.min(clear.top, change.top);
    const previousArea = { left, top,
        width: Math.max(clear.left + clear.width, change.left + change.width) - left,
        height: Math.max(clear.top + clear.height, change.top + change.height) - top };
    const area = yield* clearedLayerBounds(previous, current, fuzz, previousArea);
    // An empty drawing area still needs the preceding Background disposal.
    return { area, previousArea };
}

// Compare against the canvas after Background disposal clears its rectangle.
export function* clearedLayerBounds(previous: Frame, current: Frame, fuzz: number, clear: { left: number; top: number; width: number; height: number }): ReturnType<typeof compareLayerBounds> {
    const comparison = compareLayerBounds({ ...previous, hasAlpha: true }, current, fuzz, "compareany");
    let next = comparison.next();
    while (!next.done) {
        const request = next.value;
        let data = yield request;
        if (request && request.image === 0 && !request.hue && data) {
            data = data.slice();
            for (let i = 3; i < data.length; i += 4) {
                const pixel = (request.position + i - 3) / 4;
                const x = pixel % previous.width, y = Math.floor(pixel / previous.width);
                if (!previous.hasAlpha) data[i] = data instanceof Uint16Array ? 65535 : 255;
                if (x >= clear.left && x < clear.left + clear.width && y >= clear.top && y < clear.top + clear.height) data[i] = 0;
            }
        }
        next = comparison.next(data);
    }
    return next.value;
}

// The first frame can restore the empty canvas before drawing a transparent replacement.
// OptimizePlus may still prefer a clearing patch when its total area is smaller.
export function* initialFrameRestoreBounds(previous: Frame, current: Frame, fuzz: number, duplicate: boolean): ReturnType<typeof compareLayerBounds> {
    const clear = yield* compareLayerBounds(previous, current, 0, "compareclear");
    if (!clear) return;
    const restored = yield* compareLayerBounds({ ...current, width: 0, height: 0 }, current, fuzz, "compareany");
    if (!restored) return;
    if (duplicate) {
        const area = yield* clearedLayerBounds(previous, current, fuzz, clear);
        if (clear.width * clear.height + (area ? area.width * area.height : 1) < restored.width * restored.height) return;
    }
    return restored;
}

export function* optimizeTransparencyPixels(previous: Frame, current: Frame & Pick<RgbaImage, "space"> & { region?: Region | undefined }, fuzz: number, mask?: { width: number; height: number }): Generator<ConvolveRequest | undefined, void, Uint8Array | undefined> {
    const dx = (current.virtualCanvas?.x ?? 0) - (previous.virtualCanvas?.x ?? 0);
    const dy = (current.virtualCanvas?.y ?? 0) - (previous.virtualCanvas?.y ?? 0);
    for (let y = 0; y < current.height; y++) {
        for (let x = 0; x < current.width; x += 1024) {
            yield;
            const count = Math.min(1024, current.width - x), position = (y * current.width + x) * 4;
            const data = new Uint16Array((yield { kind: "read", highDepth: true, position, length: count * 4 })!.slice().buffer);
            // CMYK uses the fourth working sample for black, not alpha.
            const hue = current.space === "cmyk" ? undefined
                : new Float64Array((yield { kind: "read", hue: true, position, length: count * 4 })!.slice().buffer);
            const start = Math.max(0, x + dx), end = Math.min(previous.width, x + dx + count), py = y + dy;
            const prior = py >= 0 && py < previous.height && end > start
                ? new Uint16Array((yield { kind: "read", image: 1, highDepth: true, position: (py * previous.width + start) * 4, length: (end - start) * 4 })!.slice().buffer) : undefined;
            const maskX = mask ? Math.min(x, mask.width - 1) : 0;
            const maskCount = mask ? Math.min(count, mask.width - maskX) : 0;
            const protection = mask ? (yield { kind: "read", image: 2, position: (Math.min(y, mask.height - 1) * mask.width + maskX) * 4, length: maskCount * 4 })! : undefined;
            for (let pixel = 0; pixel < count; pixel++) {
                if (current.region && !regionContains(current.region, x + pixel, y)) continue;
                const m = Math.min(pixel, maskCount - 1) * 4;
                if (protection && 0.212656 * protection[m]! + 0.715158 * protection[m + 1]! + 0.072186 * protection[m + 2]! > 127.5) continue;
                const i = pixel * 4, px = x + pixel + dx, j = (px - start) * 4;
                if (prior && px >= start && px < end && matchesAlphaFloodfill(data[i]! / 257, data[i + 1]! / 257, data[i + 2]! / 257, data[i + 3]! / 257, prior[j]! / 257, prior[j + 1]! / 257, prior[j + 2]! / 257, prior[j + 3]! / 257, fuzz)) {
                    data[i + 3] = 0;
                    if (hue?.length) hue[i + 3] = 0;
                }
            }
            yield { kind: "write", highDepth: true, position, data: new Uint8Array(data.buffer) };
            if (hue?.length) yield { kind: "write", hue: true, position, data: new Uint8Array(hue.buffer) };
        }
    }
}

// Coalesced frames must retain the displayed pixel when its change is within fuzz.
// The encoder can then optimize those pixels using its exact comparisons.
export function* optimizePlusPixels(current: Frame, fuzz: number): Generator<ConvolveRequest | undefined, void, Uint8Array | undefined> {
    for (let position = 0; position < current.width * current.height * 4; position += 4096) {
        yield;
        const length = Math.min(4096, current.width * current.height * 4 - position);
        const data = new Uint8Array((yield { kind: "read", position, length })!);
        const prior = (yield { kind: "read", image: 1, position, length })!;
        for (let i = 0; i < length; i += 4) {
            if (matchesAlphaFloodfill(data[i]!, data[i + 1]!, data[i + 2]!, data[i + 3]!, prior[i]!, prior[i + 1]!, prior[i + 2]!, prior[i + 3]!, fuzz)) {
                data.set(prior.subarray(i, i + 4), i);
            }
        }
        yield { kind: "write", position, data };
    }
}
