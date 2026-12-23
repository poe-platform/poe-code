import { readMagickMetadata as readImageMetadata, readMagickMetadataFromSource as readImageMetadataFromSource } from "./image-raster.js";
import { createPsdReader } from "@poe-code/image-ast/portable";
import { createTxtMetadataReader } from "@poe-code/image-ast/portable";
import { createFloatmapMetadataReader } from "@poe-code/image-ast/portable";
import { createMiffMetadataReader } from "@poe-code/image-ast/portable";
import { retainIdentifyMngMetadata } from "./identify-mng.js";
import { indexIdentifyGif } from "./identify-gif.js";
import { retainIdentifyIcoDirectory } from "./identify-ico.js";
import {statFusePath} from "@poe-code/safe-fs/runtime-core";
import { magickInput, StoredImageStack } from "./stored-stack.js";
import { readApng, createApngMetadataReader } from "./apng-input.js";
import type { rawRasterInput } from "./raw-rgb.js";
import { storedHistogram, identifyHistogramColorLimit } from "./text-output.js";
import { identifyStoredStatistics } from "./identify-statistics.js";
import { identifyStoredHull } from "./identify-hull.js";
import { identifyStoredFeatures } from "./identify-features.js";
import { identifyStoredMoments } from "./identify-moments.js";
import { decodeFileImage, jpegPalette, pngInputMetadata } from "./image-raster.js";
import { withImageInputs, type ImageFileInput, type ImageInputReader } from "./image-input.js";
import { createNetpbmMetadataReader, createTiffMetadataReader, tryPdfMetadata, UnsupportedStoredResource, UnsupportedImageFormat, type ImageMetadata, type RetainedImageMetadata, type SharpInputOptions, type ImageByteSource, type StoredRgbaImage, type ImageByteStorage } from "@poe-code/image-ast/portable";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { FsError } from "@poe-code/safe-fs/contracts";
import { resolvePath } from "safe-bash-contracts/path";
import type { ByteSink } from "safe-bash-contracts/io";
export interface IdentifyFileInput extends ImageFileInput {
    readonly stdout?: ByteSink;
    readonly stderr?: ByteSink;
}
export type IdentifyInspection = {
    readonly metadata: ImageMetadata;
    readonly size: number;
    readonly histogram?: string;
    readonly details?: string;
    readonly statistics?: string;
    readonly bytes?: Uint8Array;
    readonly formatted?: string;
    readonly moments?: string;
    readonly features?: string;
    readonly hull?: string;
} | {
    readonly error: unknown;
};
export interface IdentifyRaster {
    readonly image: StoredRgbaImage;
    readonly storage: ImageByteStorage & Partial<Pick<PagedStorage, "retainMemory">>;
}
export type IdentifyFileReader = (path: string, inputOptions: SharpInputOptions, verbose: boolean, custom?: (metadata: RetainedImageMetadata, size: number, pixels: () => Promise<IdentifyRaster>) => Promise<string>, hullPrecision?: number, momentsPrecision?: number, statisticsPrecision?: number, rawInput?: (size: number) => ReturnType<typeof rawRasterInput>, transform?: (metadata: ImageMetadata, pixels: () => Promise<StoredRgbaImage>, storage: PagedStorage) => Promise<StoredRgbaImage | undefined>, describe?: (metadata: ImageMetadata, pixels: () => Promise<IdentifyRaster>) => Promise<string>, fullRead?: boolean, featureDistance?: number) => Promise<IdentifyInspection | undefined>;
class ReadFailure extends Error {
    constructor(readonly reason: unknown) { super("Image read failed"); }
}
/** Native identify exposes source palettes and loaded HEIF metadata. */
export function identifyDisplayMetadata(metadata: ImageMetadata, coder?: string, header?: Uint8Array): ImageMetadata {
    // WebP source durations are milliseconds; native identify reports 1000 ticks/second.
    if (metadata.format === "webp" && metadata.ticksPerSecond === undefined)
        return { ...metadata, ticksPerSecond: 1000 };
    if (metadata.format === "tiff" && metadata.properties?.["tiff:photometric"] === "palette")
        return { ...metadata, isPalette: true, paletteSize: 2 ** (metadata.bitsPerSample ?? 8) };
    if (!["heic", "heif", "avif"].includes(metadata.format)) return pngInputMetadata(jpegPalette(metadata));
    // Native HEIF keeps the selected coder for compact mif3 containers.
    if ((coder === "heic" || coder === "heif" || coder === "avif") && header
        && String.fromCharCode(...header.subarray(4, 12)) === "ftypmif3") metadata = { ...metadata, format: coder };
    const swap = metadata.orientation !== undefined && metadata.orientation >= 5 && metadata.orientation <= 8;
    const { width, height } = metadata.heifCleanAperture ?? metadata;
    // Native HEIF loads monochrome luma into RGB, including metadata-only ping.
    return { ...metadata, space: "srgb", channels: metadata.hasAlpha ? 4 : 3, width: swap ? height : width, height: swap ? width : height, orientation: 1 };
}
export async function withIdentifyFiles<T>(input: IdentifyFileInput, stdinBytes: Uint8Array | undefined, signal: AbortSignal, run: (reader: IdentifyFileReader, load: ImageInputReader) => Promise<T>): Promise<T> {
    const { filesystem: fs, cwd, env = {} } = input, io = { signal };
    return withImageInputs(input, stdinBytes, signal, async (load) => {
        // Keep the loader callback alive so revision verification and handle cleanup
        // still bracket every inspection of the same input, including derived frames.
        let owned: { path: string; source: Promise<ImageByteSource | undefined>; release: () => void; done: Promise<unknown>; storage: PagedStorage; psd?: Awaited<ReturnType<typeof createPsdReader>> | null; txt?: Awaited<ReturnType<typeof createTxtMetadataReader>> | null; floatmap?: Awaited<ReturnType<typeof createFloatmapMetadataReader>> | null; miff?: Awaited<ReturnType<typeof createMiffMetadataReader>> | null; gif?: Awaited<ReturnType<typeof indexIdentifyGif>>; tiff?: Awaited<ReturnType<typeof createTiffMetadataReader>>; netpbm?: Awaited<ReturnType<typeof createNetpbmMetadataReader>>; webp?: RetainedImageMetadata; mng?: RetainedImageMetadata; ico?: ImageByteSource; apng?: Awaited<ReturnType<typeof createApngMetadataReader>>; apngFrames?: StoredImageStack; validated: boolean } | undefined;
        const retire = async () => {
            if (!owned) return;
            const previous = owned;
            owned = undefined;
            previous.release();
            try { await previous.done; }
            finally { await previous.storage.close(); }
        };
        const acquire = async (path: string) => {
            if (owned?.path === path) return owned;
            await retire();
            let ready!: (source: ImageByteSource | undefined) => void, fail!: (error: unknown) => void, release!: () => void;
            const source = new Promise<ImageByteSource | undefined>((resolve, reject) => { ready = resolve; fail = reject; });
            const released = new Promise<void>(resolve => { release = resolve; });
            const done = load(path, async source => { ready(source); await released; });
            void done.then(() => ready(undefined), fail);
            owned = { path, source, release, done, storage: new PagedStorage({ fs, cwd, env, signal, ...(input.memoryBudget ? { memoryBudget: input.memoryBudget } : {}) }), validated: false };
            return owned;
        };
        const read: IdentifyFileReader = async (path, inputOptions, verbose, custom, hullPrecision, momentsPrecision, statisticsPrecision, rawInput, transform, describe, fullRead, featureDistance) => {
            const { page, ...readOptions } = inputOptions;
            const apng = path.toLowerCase().startsWith("apng:");
            const heifCoder = (["heic", "heif", "avif"] as const).find(coder => path.toLowerCase().startsWith(`${coder}:`));
            if (apng || heifCoder) path = path.slice(5);
            const retained = await acquire(path);
            const storage = apng ? retained.storage : new PagedStorage({ fs, cwd, env, signal, ...(input.memoryBudget ? { memoryBudget: input.memoryBudget } : {}) });
            let failed = true;
            try {
                const inspect = async (source: ImageByteSource): Promise<IdentifyInspection> => {
                    signal.throwIfAborted();
                    // Keep bounded source, inflate, scanline and pixel-copy windows admitted
                    // through decoding and inspection; backing pages are charged separately.
                    storage.retainMemory(8 * 16384);
                    const size = source.size;
                    const stat = verbose && path !== "-" ? await statFusePath(fs, resolvePath(cwd, path), io) : undefined;
                    const dates = stat ? { "date:create": new Date(Number(stat.ctimeNs??0n)/1_000_000).toISOString().slice(0, 19) + "+00:00", "date:modify": new Date(Number(stat.mtimeNs??0n)/1_000_000).toISOString().slice(0, 19) + "+00:00" } : undefined;
                    const options = { ...readOptions, coalesce: false, ...(page === undefined || rawInput ? {} : { page }) }, checked: ImageByteSource = { get size() { return source.size; }, async read(position, length, options) {
                            try {
                                return await source.read(position, length, options);
                            }
                            catch (error) {
                                throw error instanceof ReadFailure ? error : new ReadFailure(error);
                            }
                        } };
                    try {
                        if (rawInput) {
                            const original = source, raw = rawInput(size);
                            source = { size: raw.size, async read(position, length) {
                                const steps = raw.read(position, length, page ?? 0);
                                let next = steps.next();
                                while (!next.done) next = steps.next(await original.read(next.value.position, next.value.length, io));
                                return next.value;
                            } };
                        }
                        {
                            try {
                                let metadata: ImageMetadata, apngImage: StoredRgbaImage | undefined;
                                let storedDelay: RetainedImageMetadata["storedDelay"];
                                const pixels = async (): Promise<StoredRgbaImage> => {
                                    if (!apng) return decodeFileImage(checked, storage, fs, cwd, signal, options, rawInput ? undefined : retained.webp);
                                    if (!retained.apngFrames) {
                                        const frames = new StoredImageStack(storage, signal);
                                        await readApng(checked, storage, signal, async (image, _index, pages) => {
                                            // Timing already lives in retained metadata; copying its per-frame
                                            // reader into the stack would store pages squared delay entries.
                                            const { storedDelay: ignoredDelay, ...raster } = image;
                                            await frames.push({ ...raster, format: "apng", pages });
                                        });
                                        // Do not expose a partial traversal before late pixel validation.
                                        retained.apngFrames = frames;
                                    }
                                    apngImage ??= await retained.apngFrames.get(page ?? 0);
                                    if (apngImage && storedDelay) apngImage = { ...apngImage, storedDelay };
                                    if (!apngImage) throw new Error(`invalid image index ${page ?? 0}`);
                                    return apngImage;
                                };
                                if (apng) {
                                    retained.apng ??= await createApngMetadataReader(checked, retained.storage, signal);
                                    const { storedDelay: delay, ...result } = await retained.apng(options);
                                    storedDelay = delay;
                                    metadata = result;
                                } else try {
                                    const txt = !rawInput && !options.raw && !options.text && !options.create
                                        ? retained.txt === undefined ? retained.txt = await createTxtMetadataReader(checked, retained.storage, signal) ?? null : retained.txt
                                        : undefined;
                                    const miff = !rawInput && !options.raw && !options.text && !options.create
                                        ? retained.miff === undefined ? retained.miff = await createMiffMetadataReader(checked, retained.storage, signal) ?? null : retained.miff
                                        : undefined;
                                    const floatmap = !rawInput && !options.raw && !options.text && !options.create
                                        ? retained.floatmap === undefined ? retained.floatmap = await createFloatmapMetadataReader(checked, retained.storage, signal) ?? null : retained.floatmap
                                        : undefined;
                                    const psd = !rawInput && !options.raw && !options.text && !options.create
                                        ? retained.psd === undefined ? retained.psd = await createPsdReader(checked, retained.storage, signal) ?? null : retained.psd
                                        : undefined;
                                    let { storedDelay: delay, ...result }: RetainedImageMetadata = psd ? (await psd(options)).metadata : txt ? await txt(options) : floatmap ? await floatmap(options) : miff ? await miff(options) : !rawInput && !options.raw && !options.text && !options.create && retained.netpbm
                                        ? await retained.netpbm.read(options)
                                        : !rawInput && retained.tiff
                                        ? await retained.tiff(options)
                                        : !rawInput && retained.gif && (page !== undefined || retained.validated)
                                        ? await retained.gif(page ?? 0, options)
                                        : !rawInput && !options.raw && !options.text && !options.create && options.limitInputPixels === undefined && retained.webp
                                        ? retained.webp
                                        : !rawInput && !options.raw && !options.text && !options.create && options.limitInputPixels === undefined && retained.mng
                                        ? retained.mng
                                        : await readImageMetadataFromSource(checked, signal, options, retained.storage);
                                    if (result.format === "gif") {
                                        // The delay table shares the retained input lifetime across frame inspections.
                                        storedDelay = delay;
                                        if (!retained.gif || page === undefined && !retained.validated) {
                                            retained.gif ??= await indexIdentifyGif(checked, retained.storage, signal, { ...result, ...(delay ? { storedDelay: delay } : {}) });
                                            // Reattach inherited disposal after initial admission or full-source revalidation.
                                            ({ storedDelay: delay, ...result } = await retained.gif(page ?? 0, options));
                                        }
                                        if (page === undefined) retained.validated = true;
                                    }
                                    if (!rawInput && result.format === "mng") {
                                        retained.mng ??= await retainIdentifyMngMetadata(result, retained.storage, signal);
                                        ({ storedDelay: delay, ...result } = retained.mng);
                                    }
                                    // WebP metadata is independent of the selected page. Keep one validated
                                    // inventory (including delays and profiles), never encoded or pixel data,
                                    // within the owned input whose revision is checked by the loader.
                                    if (!rawInput && result.format === "webp") retained.webp ??= result;
                                    if (!rawInput && ["ico", "cur"].includes(result.containerFormat ?? result.format))
                                        retained.ico ??= await retainIdentifyIcoDirectory(checked, retained.storage, signal, result.pages!);
                                    if (result.format === "tiff") retained.tiff ??= await createTiffMetadataReader(checked, retained.storage, signal);
                                    storedDelay = delay;
                                    metadata = identifyDisplayMetadata(result, heifCoder, heifCoder ? await checked.read(0, Math.min(16, size), io) : undefined);
                                    if (!rawInput && !options.raw && !options.text && !options.create && ["pbm", "pgm", "ppm", "pam"].includes(metadata.format)) {
                                        retained.netpbm ??= await createNetpbmMetadataReader(checked, retained.storage, signal);
                                        if (page) metadata = { ...metadata, format: retained.netpbm.format };
                                    }
                                }
                                catch (error) {
                                    if (!(error instanceof UnsupportedStoredResource) || error instanceof UnsupportedImageFormat)
                                        throw error;
                                    const pdf = await tryPdfMetadata(checked, fs, cwd, signal, options);
                                    if (!pdf)
                                        throw error;
                                    metadata = pdf;
                                }
                                const transformed = transform ? await transform(metadata, pixels, storage) : undefined;
                                if (transformed) {
                                    const { paletteSize: ignoredPaletteSize, ...raster }: ImageMetadata = transformed;
                                    metadata = Object.assign({ ...raster, ...(transformed.isPalette && metadata.paletteSize !== undefined ? { paletteSize: metadata.paletteSize } : {}), format: metadata.format, ...(metadata.pages === undefined ? {} : { pages: metadata.pages }) }, { [magickInput]: { originalWidth: metadata.width, originalHeight: metadata.height } });
                                }
                                if (custom)
                                    return { metadata, size, formatted: await custom(storedDelay && !transformed ? { ...metadata, storedDelay } : metadata, size, async () => ({ image: transformed ?? await pixels(), storage })) };
                                if (fullRead && !verbose && !transformed) await pixels();
                                const image = verbose ? transformed ?? await pixels() : undefined;
                                const statistics = image ? await identifyStoredStatistics(image, storage, statisticsPrecision ?? 6, signal) : undefined;
                                let histogram: string | undefined;
                                if (image) {
                                    histogram = "";
                                    for await (const line of storedHistogram(image, storage, signal, statisticsPrecision ?? 6, identifyHistogramColorLimit)) histogram += line;
                                }
                                const hull = image && hullPrecision !== undefined ? await identifyStoredHull(image, storage, hullPrecision, signal) : undefined;
                                const features = image && featureDistance !== undefined ? await identifyStoredFeatures(image, storage, featureDistance, statisticsPrecision ?? 6, signal) : undefined;
                                const moments = image && momentsPrecision !== undefined ? await identifyStoredMoments(image, storage, momentsPrecision, signal) : undefined;
                                const details = image && describe ? await describe({ ...image, ...metadata, properties: { ...dates, ...metadata.properties } }, async () => ({ image, storage })) : undefined;
                                return { metadata, size, ...(features === undefined ? {} : { features }), ...(details === undefined ? {} : { details }), ...(statistics === undefined ? {} : { statistics }), ...(histogram === undefined ? {} : { histogram }), ...(moments === undefined ? {} : { moments }), ...(hull === undefined ? {} : { hull }) };
                            }
                            catch (error) {
                                if (!(error instanceof UnsupportedStoredResource) || error instanceof UnsupportedImageFormat)
                                    throw error;
                            }
                        }
                        const bytes = new Uint8Array(source.size);
                        for (let position = 0; position < source.size; position += 16384) {
                            signal.throwIfAborted();
                            bytes.set(await checked.read(position, Math.min(16384, source.size - position), io), position);
                        }
                        const metadata = identifyDisplayMetadata(readImageMetadata(bytes, options), heifCoder, bytes);
                        return { metadata: dates ? { ...metadata, properties: { ...dates, ...metadata.properties } } : metadata, size, bytes };
                    }
                    catch (error) {
                        signal.throwIfAborted();
                        if (error instanceof ReadFailure)
                            throw error.reason;
                        if (error instanceof FsError)
                            throw error;
                        return { error };
                    }
                };
                const source = retained.ico ?? await retained.source;
                const result = source ? await inspect(source) : undefined;
                failed = false;
                return result;
            }
            finally {
                try {
                    if (!apng) await storage.close();
                }
                catch (error) {
                    if (!failed)
                        await Promise.reject(error);
                }
            }
        };
        let failed = true;
        try {
            const result = await run(read, load);
            failed = false;
            return result;
        } finally {
            try { await retire(); }
            catch (error) { if (!failed) await Promise.reject(error); }
        }
    });
}
