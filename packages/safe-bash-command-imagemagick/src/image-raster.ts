import { rleMetadata, rlePixelSteps } from "./rle-input.js";
import { yieldTurn } from "safe-bash-contracts/yield";
import { readImageMetadata, readImageMetadataFromSource, decodeWebpToStorage, decodeImage, type RgbaImage, type ImageMetadata, decodeImageToStorage, tryPdfDecode, UnsupportedStoredResource, UnsupportedImageFormat, type ImageByteSource, type ImageByteStorage, type SharpInputOptions, type StoredRgbaImage } from "@poe-code/image-ast/portable";
import { magickInput } from "./stored-stack.js";
import type { FuseFileSystem } from "@poe-code/safe-fs/contracts";
import type { HueMetadata } from "./colorspace-hue.js";

export function readMagickMetadata(bytes: Uint8Array, options?: SharpInputOptions): ImageMetadata {
    return rleMetadata(bytes, bytes.length, options) ?? readImageMetadata(bytes, options);
}

export async function readMagickMetadataFromSource(...args: Parameters<typeof readImageMetadataFromSource>): ReturnType<typeof readImageMetadataFromSource> {
    const [source, signal, options] = args;
    signal.throwIfAborted();
    return rleMetadata(await source.read(0, Math.min(16, source.size), { signal }), source.size, options)
        ?? readImageMetadataFromSource(...args);
}

/** Native JPEG reads retain all 256 gray entries, including unused shades. */
export function jpegPalette<T extends Pick<ImageMetadata, "format" | "channels">>(image: T): T {
    return image.format === "jpeg" && image.channels === 1
        ? { ...image, isPalette: true, paletteSize: 256,
            indexedColors: Array.from({ length: 256 }, (_, gray) => 0xff000000 + gray * 0x010101) }
        : image;
}

/** Native PNG reads establish color intent and gray types before inspecting pixels. */
export function pngInputMetadata<T extends ImageMetadata & Pick<HueMetadata, "magickColorspace">>(image: T): T {
    if (image.format !== "png") return image;
    const color = image.properties?.["png:IHDR.color-type-orig"];
    // Nonlinear color imports reset intent; linear RGB retains the decoded intent.
    if ((color === "2" || color === "3" || color === "6") && image.magickColorspace !== "RGB") return { ...image, renderingIntent: "Perceptual" };
    // The generic raster decoder expands gray tRNS to RGBA; ImageMagick keeps
    // one logical gray channel plus alpha, without changing the pixel storage.
    if (color === "0" && image.hasAlpha) return {
        ...image, space: image.depth === "ushort" ? "grey16" : "b-w", channels: 2
    };
    if (!(color === "4" || color === "0" && !image.hasAlpha)) return image;
    return { ...image, [magickInput]: { imageType: image.hasAlpha ? "GrayscaleAlpha" : "Grayscale" } };
}

/** Raster file adapters keep PDF indexes and pixels in the caller's storage. */
export async function decodeFileImage(source: ImageByteSource, storage: ImageByteStorage, filesystem: FuseFileSystem, cwd: string, signal: AbortSignal, options: SharpInputOptions, webpMetadata?: ImageMetadata): Promise<StoredRgbaImage> {
    const metadata = webpMetadata ? undefined : rleMetadata(await source.read(0, Math.min(16, source.size), { signal }), source.size, options);
    if (metadata) {
        const position = storage.allocate(metadata.width * metadata.height * 4);
        const steps = rlePixelSteps(metadata.width, metadata.height, source.size);
        let next = steps.next();
        while (!next.done) {
            await yieldTurn(signal);
            const step = next.value;
            if ("samples" in step) {
                const bytes = await storage.read(position + step.position, step.samples.length * 4, { signal });
                for (let i = 0; i < step.samples.length; i++) { bytes[i * 4 + step.channel] = step.samples[i]!; bytes[i * 4 + 3] = 255; }
                await storage.write(position + step.position, bytes, { signal });
                next = steps.next(new Uint8Array());
            } else next = steps.next(await source.read(step.position, step.length, { signal }));
        }
        return { ...metadata, position };
    }
    try {
        const image = pngInputMetadata(jpegPalette(webpMetadata && !options.raw && !options.text && !options.create
            ? await decodeWebpToStorage(source, storage, signal, options, webpMetadata)
            : await decodeImageToStorage(source, storage, signal, { ...options, hdrPreserveScanlineOrder: true })));
        // Native WBMP/OTB admission compares each dimension with the entire file size.
        if ((image.format === "wbmp" || image.format === "otb") && (image.width > source.size || image.height > source.size)) throw new Error("insufficient image data in file");
        // ImageMagick 7.1.2-37 retains WebP's millisecond clock.
        if (image.format === "webp") return { ...image, ticksPerSecond: image.ticksPerSecond ?? 1000 };
        if (image.format === "exr" && image.storedDataFloat) {
            for (let offset = 0; offset < image.storedDataFloat.length; offset += 4096) {
                signal.throwIfAborted();
                const length = Math.min(4096, image.storedDataFloat.length - offset);
                const bytes = await storage.read(image.storedDataFloat.position + offset * 4, length * 4, { signal });
                const samples = new Float32Array(bytes.slice().buffer), data = new Uint8Array(length), data16 = new Uint16Array(length);
                roundExrSamples(samples, data, data16);
                await storage.write(image.storedDataFloat.position + offset * 4, new Uint8Array(samples.buffer), { signal });
                await storage.write(image.position + offset, data, { signal });
                if (image.storedData16) await storage.write(image.storedData16.position + offset * 2, new Uint8Array(data16.buffer), { signal });
            }
        }
        return image;
    } catch (error) {
        if (!(error instanceof UnsupportedStoredResource) || error instanceof UnsupportedImageFormat) throw error;
        const pdf = await tryPdfDecode(source, storage, filesystem, cwd, signal, options);
        if (pdf) return pdf;
        throw error;
    }
}

/** ImageMagick's OpenEXR Rgba reader imports channels through binary16. */
function roundExrSamples(samples: Float32Array, data: Uint8Array, data16?: Uint16Array): void {
    for (let i = 0; i < samples.length; i++) {
        const value = samples[i]!, magnitude = Math.abs(value);
        let rounded = value;
        if (Number.isFinite(value) && magnitude !== 0) {
            const step = 2 ** Math.max(-24, Math.floor(Math.log2(magnitude)) - 10);
            const scaled = magnitude / step, lower = Math.floor(scaled);
            const nearest = scaled - lower === .5 ? lower + (lower % 2) : Math.round(scaled);
            rounded = Math.sign(value) * (magnitude >= 65520 ? Infinity : nearest * step);
        }
        samples[i] = rounded;
        const bounded = Math.max(0, Math.min(1, rounded));
        data[i] = Math.round(bounded * 255);
        if (data16) data16[i] = Math.round(bounded * 65535);
    }
}

export function decodeMagickImage(bytes: Uint8Array, options?: SharpInputOptions): RgbaImage {
    const metadata = rleMetadata(bytes, bytes.length, options);
    if (metadata) {
        const data = new Uint8Array(metadata.width * metadata.height * 4);
        const steps = rlePixelSteps(metadata.width, metadata.height, bytes.length);
        let next = steps.next();
        while (!next.done) {
            const step = next.value;
            if ("samples" in step) {
                for (let i = 0; i < step.samples.length; i++) { data[step.position + i * 4 + step.channel] = step.samples[i]!; data[step.position + i * 4 + 3] = 255; }
                next = steps.next(new Uint8Array());
            } else next = steps.next(bytes.subarray(step.position, step.position + step.length));
        }
        return { ...metadata, data };
    }
    const image = pngInputMetadata(jpegPalette(decodeImage(bytes, options)));
    // Native WBMP/OTB admission compares each dimension with the entire file size.
    if ((image.format === "wbmp" || image.format === "otb") && (image.width > bytes.length || image.height > bytes.length)) throw new Error("insufficient image data in file");
    if (image.format === "webp") return { ...image, ticksPerSecond: image.ticksPerSecond ?? 1000 };
    if (image.format === "exr" && image.dataFloat) roundExrSamples(image.dataFloat, image.data, image.data16);
    return image;
}
