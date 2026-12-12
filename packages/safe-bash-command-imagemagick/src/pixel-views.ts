import { yieldTurn } from "safe-bash-contracts/yield";
import type { StoredRgbaImage } from "@poe-code/image-ast/portable";
import { composite16PixelSteps } from "./composite16.js";
import type { PixelStorage } from "./pixel-storage.js";

export async function prepareStored16BitOutput(image: StoredRgbaImage, storage: PixelStorage, signal: AbortSignal): Promise<StoredRgbaImage> {
    const source = image.storedEvaluateSamples;
    if (source === undefined) return image;
    const length = image.width * image.height * 4, position = storage.allocate(length * 2);
    for (let offset = 0; offset < length; offset += 2048) {
        if (offset % 262144 === 0) await yieldTurn(signal);
        const bytes = await storage.read(source + offset * 8, Math.min(2048, length - offset) * 8);
        const samples = Uint16Array.from(new Float64Array(bytes.slice().buffer), value => Math.round(Math.max(0, Math.min(65535, Math.fround(value * 257)))));
        await storage.write(position + offset * 2, new Uint8Array(samples.buffer));
    }
    return { ...image, storedData16: { position, length } };
}

export function prepareStoredInactiveAlphaOutput(image: StoredRgbaImage, storage: PixelStorage): StoredRgbaImage {
    if (image.hasAlpha) return image;
    const length = image.width * image.height * 4;
    const opaque = (source: number, stride: number, alpha: number) => storage.derive(length * stride, async (offset, count) => {
        const bytes = new Uint8Array(await storage.read(source + offset, count));
        const sample = stride === 8 ? new Uint8Array(new Float64Array([alpha]).buffer)
            : stride === 2 ? new Uint8Array(new Uint16Array([alpha]).buffer) : new Uint8Array([alpha]);
        for (let i = 0; i < bytes.length; i++) if (Math.floor((offset + i) / stride) % 4 === 3) bytes[i] = sample[(offset + i) % stride]!;
        return bytes;
    });
    return { ...image, position: opaque(image.position, 1, 255),
        ...(image.storedData16 ? { storedData16: { ...image.storedData16, position: opaque(image.storedData16.position, 2, 65535) } } : {}),
        ...(image.storedEvaluateSamples === undefined ? {} : { storedEvaluateSamples: opaque(image.storedEvaluateSamples, 8, 255) }),
        ...(image.space === "cmyk" || image.storedHueSamples === undefined ? {} : { storedHueSamples: opaque(image.storedHueSamples, 8, 1) }) };
}

/** Montage owns its canvas. Evaluate only requested spans, retaining both exact and byte planes. */
export function compositeStoredView(base: StoredRgbaImage, overlay: StoredRgbaImage, storage: PixelStorage, left: number, top: number, hasAlpha: boolean): StoredRgbaImage {
    const highDepth = !!(base.storedData16 || overlay.storedData16), length = base.width * base.height * 4;
    const derive = (stride: number, evaluate = false) => storage.derive(length * stride, async (offset, count) => {
        const start = Math.floor(offset / (4 * stride)), end = Math.ceil((offset + count) / (4 * stride));
        const output = new Uint8Array((end - start) * 4 * stride);
        const steps = composite16PixelSteps(base, overlay, left, top, "over", undefined, false, 0, true, undefined, false, undefined, [start, end]);
        let next = steps.next();
        while (!next.done) {
            const request = next.value;
            let reply: Uint8Array | undefined;
            if (request?.kind === "read") {
                const image = request.image === 1 ? overlay : base;
                const working = request.hue ? image.storedHueSamples : request.evaluate ? image.storedEvaluateSamples : undefined;
                const source = working ?? image.storedData16?.position ?? image.position;
                const size = working !== undefined ? 8 : image.storedData16 ? 2 : 1;
                reply = await storage.read(source + request.position * size, request.length * size);
                if (working === undefined && !image.storedData16) reply = new Uint8Array(Uint16Array.from(reply, value => value * 257).buffer);
            } else if (request?.kind === "write" && !request.hue && !!request.evaluate === evaluate) {
                const data = !evaluate && stride === 1 && highDepth
                    ? Uint8Array.from(new Uint16Array(request.data.slice().buffer), value => Math.round(value / 257)) : request.data;
                output.set(data, (request.position - start * 4) * stride);
            }
            next = steps.next(reply);
        }
        return output.slice(offset - start * 4 * stride, offset - start * 4 * stride + count);
    });
    return { ...base, hasAlpha, position: derive(1), storedEvaluateSamples: derive(8, true),
        ...(highDepth ? { storedData16: { position: derive(2), length } } : {}) };
}
