import {statFusePath} from "@poe-code/safe-fs/runtime-core";
import { magickInput, type MagickFormatContext } from "./stored-stack.js";
import { readApng } from "./apng-input.js";
import type { rawRasterInput } from "./raw-rgb.js";
import { storedHistogram, identifyHistogramColorLimit } from "./text-output.js";
import { identifyStoredStatistics } from "./identify-statistics.js";
import { identifyStoredHull } from "./identify-hull.js";
import { identifyStoredMoments } from "./identify-moments.js";
import { decodeFileImage, jpegPalette, pngInputMetadata } from "./image-raster.js";
import { withImageInputs, type ImageFileInput, type ImageInputReader } from "./image-input.js";
import { readImageMetadataFromSource, tryPdfMetadata, readImageMetadata, UnsupportedStoredResource, UnsupportedImageFormat, type ImageMetadata, type SharpInputOptions, type ImageByteSource, type StoredRgbaImage, type ImageByteStorage } from "@poe-code/image-ast/portable";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { FsError } from "@poe-code/safe-fs/contracts";
import { resolvePath } from "safe-bash-contracts/path";
import type { ByteSink } from "safe-bash-contracts/io";
/** PNG ping imports international text while omitting legacy text chunks. */
export function* pngPingTextKeys(size: number): Generator<{ position: number; length: number }, string[], Uint8Array> {
    const keys: string[] = [];
    for (let position = 8; position + 12 <= size;) {
        const header = yield { position, length: 8 };
        const length = new DataView(header.buffer, header.byteOffset, header.byteLength).getUint32(0);
        if (position + length + 12 > size) throw new Error("Invalid PNG chunk length");
        if (String.fromCharCode(...header.subarray(4)) === "iTXt") {
            const keyword = yield { position: position + 8, length: Math.min(length, 80) };
            const end = keyword.indexOf(0);
            if (end > 0) keys.push(String.fromCharCode(...keyword.subarray(0, end)));
        }
        position += length + 12;
    }
    return keys;
}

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
    readonly hull?: string;
} | {
    readonly error: unknown;
};
export interface IdentifyRaster {
    readonly image: StoredRgbaImage;
    readonly storage: ImageByteStorage;
}
export type IdentifyFileReader = (path: string, inputOptions: SharpInputOptions, verbose: boolean, custom?: (metadata: ImageMetadata, size: number, pixels: () => Promise<IdentifyRaster>) => Promise<string>, hullPrecision?: number, momentsPrecision?: number, statisticsPrecision?: number, rawInput?: (size: number) => ReturnType<typeof rawRasterInput>, transform?: (metadata: ImageMetadata, pixels: () => Promise<StoredRgbaImage>, storage: PagedStorage) => Promise<StoredRgbaImage | undefined>, describe?: (metadata: ImageMetadata, pixels: () => Promise<IdentifyRaster>) => Promise<string>, fullRead?: boolean) => Promise<IdentifyInspection | undefined>;
class ReadFailure extends Error {
    constructor(readonly reason: unknown) { super("Image read failed"); }
}
/** Native identify exposes source palettes and loaded HEIF metadata. */
export function identifyDisplayMetadata(metadata: ImageMetadata, coder?: string, header?: Uint8Array): ImageMetadata {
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
    const { filesystem: fs, cwd } = input, io = { signal };
    return withImageInputs(input, stdinBytes, signal, async (load) => {
        const read: IdentifyFileReader = async (path, inputOptions, verbose, custom, hullPrecision, momentsPrecision, statisticsPrecision, rawInput, transform, describe, fullRead) => {
            const { page, ...readOptions } = inputOptions;
            const apng = path.toLowerCase().startsWith("apng:");
            const heifCoder = (["heic", "heif", "avif"] as const).find(coder => path.toLowerCase().startsWith(`${coder}:`));
            if (apng || heifCoder) path = path.slice(5);
            const storage = new PagedStorage({ fs, cwd: cwd, env: {}, signal });
            let failed = true;
            try {
                const inspect = async (source: ImageByteSource): Promise<IdentifyInspection> => {
                    const size = source.size;
                    const stat = verbose && path !== "-" ? await statFusePath(fs, resolvePath(cwd, path), io) : undefined;
                    const dates = stat ? { "date:create": new Date(Number(stat.ctimeNs??0n)/1_000_000).toISOString().slice(0, 19) + "+00:00", "date:modify": new Date(Number(stat.mtimeNs??0n)/1_000_000).toISOString().slice(0, 19) + "+00:00" } : undefined;
                    const options = { ...readOptions, coalesce: false, ...(page === undefined || rawInput ? {} : { page }) }, checked: ImageByteSource = { get size() { return source.size; }, async read(position, length, options) {
                            try {
                                return await source.read(position, length, options);
                            }
                            catch (error) {
                                throw new ReadFailure(error);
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
                                if (apng) {
                                    await readApng(checked, storage, signal, async (image, index, pages) => {
                                        if (index === (page ?? 0)) apngImage = { ...image, format: "apng", pages };
                                    });
                                    if (!apngImage) throw new Error(`invalid image index ${page ?? 0}`);
                                    metadata = apngImage;
                                } else try {
                                    const { storedDelay: ignoredDelay, ...result } = await readImageMetadataFromSource(checked, signal, options, storage);
                                    metadata = identifyDisplayMetadata(result, heifCoder, heifCoder ? await checked.read(0, Math.min(16, size), io) : undefined);
                                    if (page && ["pbm", "pgm", "ppm", "pam"].includes(metadata.format))
                                        metadata = { ...metadata, format: (await readImageMetadataFromSource(checked, signal, { page: 0 }, storage)).format };
                                }
                                catch (error) {
                                    if (!(error instanceof UnsupportedStoredResource) || error instanceof UnsupportedImageFormat)
                                        throw error;
                                    const pdf = await tryPdfMetadata(checked, fs, cwd, signal, options);
                                    if (!pdf)
                                        throw error;
                                    metadata = pdf;
                                }
                                const transformed = transform ? await transform(metadata, async () => apngImage ?? await decodeFileImage(checked, storage, fs, cwd, signal, options), storage) : undefined;
                                if (transformed) {
                                    const { paletteSize: ignoredPaletteSize, ...raster }: ImageMetadata = transformed;
                                    metadata = Object.assign({ ...raster, ...(transformed.isPalette && metadata.paletteSize !== undefined ? { paletteSize: metadata.paletteSize } : {}), format: metadata.format, ...(metadata.pages === undefined ? {} : { pages: metadata.pages }) }, { [magickInput]: { originalWidth: metadata.width, originalHeight: metadata.height } });
                                }
                                if (metadata.format === "png") {
                                    const steps = pngPingTextKeys(size);
                                    let next = steps.next();
                                    while (!next.done) next = steps.next(await checked.read(next.value.position, next.value.length, io));
                                    Object.assign(metadata, { [magickInput]: { ...(metadata as ImageMetadata & { [magickInput]?: MagickFormatContext })[magickInput], pngPingTextKeys: next.value } });
                                }
                                if (custom)
                                    return { metadata, size, formatted: await custom(metadata, size, async () => ({ image: transformed ?? apngImage ?? await decodeFileImage(checked, storage, fs, cwd, signal, options), storage })) };
                                if (fullRead && !verbose && !transformed && !apngImage) await decodeFileImage(checked, storage, fs, cwd, signal, options);
                                const image = verbose ? transformed ?? apngImage ?? await decodeFileImage(checked, storage, fs, cwd, signal, options) : undefined;
                                const statistics = image ? await identifyStoredStatistics(image, storage, statisticsPrecision ?? 6, signal) : undefined;
                                let histogram: string | undefined;
                                if (image) {
                                    histogram = "";
                                    for await (const line of storedHistogram(image, storage, signal, statisticsPrecision ?? 6, identifyHistogramColorLimit)) histogram += line;
                                }
                                const hull = image && hullPrecision !== undefined ? await identifyStoredHull(image, storage, hullPrecision, signal) : undefined;
                                const moments = image && momentsPrecision !== undefined ? await identifyStoredMoments(image, storage, momentsPrecision, signal) : undefined;
                                const details = image && describe ? await describe({ ...image, ...metadata, properties: { ...dates, ...metadata.properties } }, async () => ({ image, storage })) : undefined;
                                return { metadata, size, ...(details === undefined ? {} : { details }), ...(statistics === undefined ? {} : { statistics }), ...(histogram === undefined ? {} : { histogram }), ...(moments === undefined ? {} : { moments }), ...(hull === undefined ? {} : { hull }) };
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
                const result = await load(path, inspect);
                failed = false;
                return result;
            }
            finally {
                try {
                    await storage.close();
                }
                catch (error) {
                    if (!failed)
                        await Promise.reject(error);
                }
            }
        };
        return run(read, load);
    });
}
