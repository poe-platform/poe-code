import { readMagickMetadata as readImageMetadata, readMagickMetadataFromSource as readImageMetadataFromSource } from "./image-raster.js";
import { identifyDisplayMetadata } from "./identify-file.js";
import { PixelStorage } from "./pixel-storage.js";
import {resolveFusePublicationTarget,statFusePath,writeFuseFile} from "@poe-code/safe-fs/runtime-core";
import { isMpc, mpcCachePath, mpcHeader, mpcStoredPixels, mpcSource } from "./mpc.js";
import { rawPartitionPaths } from "./raw-rgb.js";
import { decodeMagickImage as decodeImage } from "./image-raster.js";
import { magickInput, type StoredMagickImage } from "./stored-stack.js";
import { encodeStoredImage, heifOutputOptions, heifOutputProperties, isRawCoder, pngSourceOptions, type OutputEncodeOptions, type StoredRawImage } from "./raw-output.js";
import { EncodedSnapshots } from "./encoded-snapshots.js";
import { decodeFileImage } from "./image-raster.js";
import { tryPdfMetadata, tryImageFile, UnsupportedStoredResource, UnsupportedImageFormat, type ImageMetadata, type SharpInputOptions, type StoredRgbaImage, type RgbaImage, type ImageByteSource } from "@poe-code/image-ast/portable";
import { PagedStorageCache } from "@poe-code/safe-fs/storage";
import { FsError, type FuseFileSystem } from "@poe-code/safe-fs/contracts";
import { resolvePath } from "safe-bash-contracts/path";
import { writeBytes, type ByteSink } from "safe-bash-contracts/io";
import { writeFileOutput } from "safe-bash-contracts/filesystem-output-budget";
import { yieldTurn, runYieldCheckpoint } from "safe-bash-contracts/yield";
import type { CommandContext } from "safe-bash-contracts/command";
import { withImageInputs, type ImageFileInput, type ImageInputReader } from "./image-input.js";
export interface CompareFileInput extends ImageFileInput {
    readonly stdout?: ByteSink;
    readonly registerCleanup?: CommandContext["registerCleanup"];
}
export interface CompareFileSession extends Pick<CompareFileInput, "filesystem" | "cwd"> {
    synchronize: boolean;
    readonly storage: PixelStorage;
    readonly read: ImageInputReader;
    load(path: string, options: (metadata: ImageMetadata | undefined) => SharpInputOptions | Iterable<SharpInputOptions>, visit?: (image: StoredRgbaImage, options: SharpInputOptions, metadata: ImageMetadata | undefined, byteLength: number) => Promise<void>, source?: ImageByteSource | null, ping?: boolean, format?: SharpInputOptions["format"]): Promise<StoredRgbaImage | undefined>;
    retain(image: RgbaImage): Promise<StoredRgbaImage>;
    stage(image: StoredRgbaImage, path: string, encoding: OutputEncodeOptions, scene?: number): Promise<Uint8Array | undefined>;
    publishPending(): Promise<void>;
    stageText(image: StoredRgbaImage, path: string, chunks: AsyncIterable<Uint8Array>): Promise<void>;
    publish(image: StoredRgbaImage, path: string, encoding: OutputEncodeOptions): Promise<Uint8Array | undefined>;
}
export class CompareInputFailure extends Error {
    constructor(readonly reason: unknown) { super("Comparison input failed"); }
}
export async function withCompareFiles<T>(input: CompareFileInput, stdinBytes: Uint8Array | undefined, signal: AbortSignal, run: (session: CompareFileSession) => Promise<T>): Promise<T> {
    const { filesystem: fs, cwd, env = {}, stdout, registerCleanup } = input, context = { signal, ...(registerCleanup ? { registerCleanup } : {}) }, io = { signal };
    // Coalesce scratch writes into object-sized pages within the shared byte budget.
    const storage = new PixelStorage({ fs, cwd, env, signal, ...(input.memoryBudget ? { memoryBudget: input.memoryBudget } : {}) }, undefined, new PagedStorageCache(undefined, 65536));
    const snapshots = new EncodedSnapshots(storage, signal, cwd);
    let failed = true;
    const materialize = async (source: ImageByteSource) => { storage.retainMemory(source.size); const bytes = new Uint8Array(source.size); for (let offset = 0; offset < source.size; offset += 16384) {
        signal.throwIfAborted();
        bytes.set(await source.read(offset, Math.min(16384, source.size - offset), io), offset);
    } return bytes; };
    const retain = async (image: RgbaImage): Promise<StoredRgbaImage> => { const { data, data16: ignored, ...metadata } = image, position = storage.allocate(data.length); for (let offset = 0; offset < data.length; offset += 16384) {
        if (offset % 1048576 === 0)
            await yieldTurn(signal);
        await storage.write(position + offset, data.subarray(offset, offset + 16384));
    } return { ...metadata, position }; };
    const budgetedFs = new Proxy(fs, { get(target, key) {
            if (key === "publish" && target.publish)
                return async (parent: Parameters<NonNullable<FuseFileSystem["publish"]>>[0], name: Uint8Array, source: AsyncIterable<Uint8Array>, options: Parameters<NonNullable<FuseFileSystem["publish"]>>[3]) => {
                    runYieldCheckpoint(signal);
                    return target.publish!(parent, name, (async function* () { for await (const chunk of source) {
                        runYieldCheckpoint(signal);
                        await writeFileOutput(context, chunk, async () => {});
                        yield chunk;
                    }
                    runYieldCheckpoint(signal);
                    })(), options);
                };
            const value = Reflect.get(target, key, target);
            return typeof value === "function" ? value.bind(target) : value;
        } });
    try {
        // Stream/read copies (two 16 KiB spans) overlap with the largest mirror
        // tile (32 x 32 RGBA Float64 samples). Storage pages and resize caches
        // are admitted separately; source and sink buffers belong to the caller.
        storage.retainMemory(2 * 16384 + 32 * 32 * 4 * 8);
        const result = await withImageInputs(input, stdinBytes, signal, async (read) => {
        const publishImage = async (image: StoredRgbaImage, path: string, encoding: OutputEncodeOptions, snapshot?: NonNullable<import("@poe-code/image-ast/portable").StoredImageFileInput["encoded"]>, retire = true): Promise<Uint8Array | undefined> => {
                runYieldCheckpoint(signal);
                if (encoding.format === "mpc" && path === "-") throw new Error("MPC output requires a filename for its pixel cache");
                encoding = { ...encoding, outputFilename: path };
                if (encoding.format === "png" && encoding.pngCoder === "png00") encoding = pngSourceOptions(image, encoding);
                if (encoding.format === "pnm" && encoding.inputType === "truecolor") encoding = { ...encoding, format: "ppm", netpbmAscii: false };
                if (encoding.format === "pnm" && !image.storedNetpbmPages?.length && (image as StoredMagickImage)[magickInput]?.imageType?.startsWith("Grayscale")) encoding = { ...encoding, format: "pgm" };
                if (["heic", "heif", "avif"].includes(encoding.format)) {
                    image = { ...image, properties: heifOutputProperties(image, encoding.rawDefines) };
                    encoding = { ...encoding, ...heifOutputOptions(encoding.rawDefines) };
                }
                if (encoding.format === "heic" || encoding.format === "heif")
                    encoding = { ...encoding, lossless: (encoding.quality ?? 0) >= 100 };
                if (encoding.format === "pam") encoding = { ...encoding, netpbmDepth: encoding.netpbmDepth ?? image.bitsPerSample ?? (image.depth === "ushort" ? 16 : 8) };
                try {
                if (!session.synchronize && !encoding.inline && !(encoding.format === "pnm" && image.storedNetpbmPages?.length) && encoding.format !== "jbig" && encoding.format !== "cip" && encoding.format !== "mat" && encoding.format !== "rgf" && encoding.format !== "pict" && encoding.format !== "bayer" && encoding.format !== "sf3" && encoding.format !== "strimg" && encoding.format !== "avs" && encoding.format !== "aai" && (path !== "-" || snapshot) && encoding.format !== "pcd" && encoding.format !== "vicar" && encoding.format !== "dpx" && encoding.format !== "dcx" && encoding.format !== "pgx" && encoding.format !== "sgi" && encoding.format !== "svg" && encoding.format !== "map" && encoding.format !== "farbfeld" && encoding.format !== "isobrl" && encoding.format !== "isobrl6" && encoding.format !== "brf" && encoding.format !== "mono" && encoding.format !== "pal" && encoding.format !== "yuv" && encoding.format !== "mpc" && encoding.format !== "h") {
                    const output = resolvePath(cwd, path), info = await tryImageFile({ image, storage, ...(snapshot ? { encoded: snapshot } : {}), async close() { if (retire) { await storage.close(); await read.close(); } } }, output, { filesystem: budgetedFs, workingDirectory: cwd, signal }, { ...encoding, synthesizeExif: false, format: isRawCoder(encoding.format) ? "raw" : encoding.format });
                    if (info)
                        return;
                }
                const encoded = snapshot ? (async function* () {
                    for (let position = 0; position < snapshot.source.size; position += 16384) {
                        await yieldTurn(signal);
                        yield new Uint8Array(await snapshot.source.read(position, Math.min(16384, snapshot.source.size - position), io));
                    }
                })() : encodeStoredImage(image, storage, signal, encoding), chunks: Uint8Array[] = [];
                let size = 0;
                try {
                    if (path !== "-" || snapshot) {
                        const output = resolvePath(cwd, path);
                        if (session.synchronize) {
                            await writeFuseFile(fs, output, (async function* () {
                                for await (const chunk of encoded) {
                                    await writeFileOutput(context, chunk, async () => {});
                                    yield chunk;
                                }
                                if (retire) { await storage.close(); await read.close(); }
                            })(), { signal, flush: true });
                            return;
                        }
                        if (!budgetedFs.publish) throw new FsError("ENOTSUP", { path });
                        const original = await resolveFusePublicationTarget(fs, output, { ...io, followFinal: false });
                        const preserveIdentity = original.entry?.attr.type === "symlink";
                        const target = preserveIdentity ? await resolveFusePublicationTarget(fs, output, io) : original;
                        const expected = target.entry;
                        if (expected && expected.attr.type !== "file") throw new FsError("EINVAL", { path });
                        if (expected && expected.attr.revision === undefined) throw new FsError("ENOTSUP", { path });
                        let complete = false;
                        const stream = (async function* () {
                            yield* encoded;
                            if (retire) { await storage.close(); await read.close(); }
                            complete = true;
                        })();
                        try {
                            await budgetedFs.publish(target.parent, target.name, stream, {
                                expected: expected?.attr.revision ?? null, ancestors: target.ancestors,
                                ...(expected?.attr.mode === undefined ? {} : { mode: expected.attr.mode & 0o7777 }),
                                preserveIdentity: preserveIdentity && expected !== undefined, signal
                            });
                            if (!complete) throw new FsError("EIO", { path, message: "Image publisher returned before consuming output" });
                        } finally { await stream.return(undefined); }
                        return;
                    }
                    for await (const chunk of encoded) {
                        runYieldCheckpoint(signal);
                        if (stdout)
                            await writeBytes(stdout, chunk, signal);
                        else {
                            chunks.push(chunk);
                            size += chunk.length;
                        }
                    }
                }
                finally {
                    await encoded.return(undefined);
                }
                if (stdout)
                    return;
                const bytes = new Uint8Array(size);
                let offset = 0;
                for (const chunk of chunks) {
                    bytes.set(chunk, offset);
                    offset += chunk.length;
                }
                return bytes;
                } catch (error) {
                    signal.throwIfAborted();
                    if (error instanceof FsError && ["ENOENT", "ENOTDIR"].includes(error.code))
                        throw new FsError(error.code, { syscall: "write", path, cause: error });
                    throw error;
                }
            };
        const stage = async (image: StoredRawImage, path: string, encoding: OutputEncodeOptions, scene?: number) => {
            encoding = { ...encoding, outputFilename: path };
            if (encoding.format === "mpc") {
                const header = mpcHeader(image);
                const info = { format: "raw", width: image.width, height: image.height, channels: image.hasAlpha ? 4 : 3, premultiplied: false };
                await snapshots.stage(image, mpcCachePath(path), { format: "raw" }, (async function* () {
                    let size = 0;
                    for await (const chunk of mpcStoredPixels(image, storage, signal)) { size += chunk.length; yield chunk; }
                    return { ...info, size };
                })());
                await snapshots.stage(image, path, { format: "raw" }, (async function* () { yield header; return { ...info, size: header.length }; })());
                return;
            }
            if ((!isRawCoder(encoding.format) && encoding.format !== "yuv") || encoding.rawInterlace !== "partition") return snapshots.stage(image, path, encoding);
            let size = 0, chromaSize = 0;
            for (let index = 0; index < (image.rawFrames?.length ?? 1); index++) {
                const frame = image.rawFrames ? await image.rawFrames.at(index) : image;
                const requestedDepth = encoding.netpbmDepth ?? frame.bitsPerSample ?? (frame.depth === "ushort" ? 16 : 8);
                const depth = encoding.tiffFloatDepth ?? ([1, 2, 4, 10, 12, 32, 64].includes(requestedDepth) ? requestedDepth : requestedDepth > 8 ? 16 : 8);
                if (encoding.format === "yuv") {
                    const factors = (encoding.samplingFactor ?? "2x2").toLowerCase().split("x").map(Number);
                    const horizontal = factors[0]!, vertical = factors[1] ?? horizontal;
                    const lumaSize = (frame.width + frame.width % horizontal) * (frame.height + frame.height % vertical) * (requestedDepth <= 8 ? 1 : 2);
                    size += lumaSize;
                    chromaSize += lumaSize / horizontal / vertical;
                } else size += Math.ceil(frame.width * depth / 8) * frame.height;
            }
            const encoder = encodeStoredImage(image, storage, signal, encoding);
            try {
                for (const [channel, target] of rawPartitionPaths(path, encoding.format, scene).entries()) {
                    const partitionSize = encoding.format === "yuv" && channel > 0 ? chromaSize : size;
                    const source = (async function* () {
                        let written = 0;
                        while (written < partitionSize) {
                            const next = await encoder.next();
                            if (next.done || written + next.value.length > partitionSize) throw new Error("Invalid raw partition size");
                            written += next.value.length;
                            yield next.value;
                        }
                        return { format: "raw", width: image.width, height: image.height, channels: 1, premultiplied: false, size: partitionSize };
                    })();
                    await snapshots.stage(image, target, encoding, source);
                }
            } finally { await encoder.return(undefined); }
        };
        const publishPending = async () => {
            let index = 0;
            for await (const [path, snapshot] of snapshots) await publishImage(snapshot.image, path, snapshot.encoding, snapshot.encoded, ++index === snapshots.size);
            snapshots.clear();
        };
        const session: CompareFileSession = { filesystem: fs, cwd, synchronize: false, storage, retain, read,
            async load(path, options, visit, source, ping, format) {
                if (source === null) return;
                let entered = false, completed = false;
                try {
                    const consume = async (source: ImageByteSource) => {
                        entered = true;
                        let mtimeMs: number | undefined;
                        if (path !== "-") {
                            try { mtimeMs = Number((await statFusePath(fs,resolvePath(cwd,path),io)).mtimeNs ?? 0n)/1_000_000; }
                            catch (error) { if (!(error instanceof FsError) || error.code !== "ENOENT") throw error; }
                        }
                        const checked: ImageByteSource = { size: source.size, async read(position, length) { try {
                                return await source.read(position, length, io);
                            }
                            catch (error) {
                                throw new CompareInputFailure(error);
                            } } };
                        const coderOptions = format ? { format } : {};
                        let bytes: Uint8Array | undefined, metadata: ImageMetadata | undefined;
                        try {
                            // Count frames without validating rasters before the selected decoders run.
                            metadata = await readImageMetadataFromSource(checked, signal, { ...coderOptions, page: 0 }, storage);
                            // Netpbm stops at an explicit page; scan its headers to count the sequence.
                            if (["pbm", "pgm", "ppm", "pam", "pfm", "phm"].includes(metadata.format ?? "")) {
                                metadata = await readImageMetadataFromSource(checked, signal, {}, storage);
                            }
                        }
                        catch (error) {
                            if (error instanceof CompareInputFailure || error instanceof FsError || error instanceof UnsupportedImageFormat)
                                throw error;
                            if (error instanceof UnsupportedStoredResource) {
                                metadata = await tryPdfMetadata(checked, fs, cwd, signal, {}) ?? undefined;
                            }
                        }
                        const configurations = () => {
                            const requested = options(metadata);
                            return (Symbol.iterator in requested ? requested : [requested])[Symbol.iterator]();
                        };
                        let iterator = configurations(), processed = 0, last: StoredRgbaImage | undefined;
                        try {
                            let next = iterator.next();
                            while (!next.done) {
                                await yieldTurn(signal);
                                let configured = { ...next.value, ...coderOptions }, image: StoredRgbaImage;
                                try {
                                    if (ping) {
                                        const metadata = identifyDisplayMetadata(bytes ? readImageMetadata(bytes, configured) : await readImageMetadataFromSource(checked, signal, configured, storage));
                                        image = { ...metadata, position: storage.derive(metadata.width * metadata.height * 4, async (_offset, length) => new Uint8Array(length)) };
                                    } else image = bytes ? await retain(decodeImage(bytes, configured)) : await decodeFileImage(checked, storage, fs, cwd, signal, configured);
                                } catch (error) {
                                    if (!(error instanceof UnsupportedStoredResource)) throw error;
                                    bytes ??= await materialize(checked);
                                    if (!metadata) {
                                        try { metadata = readImageMetadata(bytes, { ...coderOptions, page: 0 }); } catch { /* Decoder supplies the established diagnostic. */ }
                                        if (metadata) {
                                            iterator.return?.(); iterator = configurations();
                                            for (let skipped = 0; skipped <= processed; skipped++) next = iterator.next();
                                            if (next.done) break;
                                            configured = { ...next.value, ...coderOptions };
                                        }
                                    }
                                    if (ping) {
                                        const metadata = identifyDisplayMetadata(readImageMetadata(bytes, configured), undefined, bytes);
                                        image = { ...metadata, position: storage.derive(metadata.width * metadata.height * 4, async (_offset, length) => new Uint8Array(length)) };
                                    } else image = await retain(decodeImage(bytes, configured));
                                }
                                image = Object.assign(image, { [magickInput]: {
                                    ...(image as StoredMagickImage)[magickInput],
                                    ...(ping ? { ping: true } : {}),
                                    filePath: path, byteLen: checked.size, mtimeMs,
                                    ...(metadata && ["pbm", "pgm", "ppm", "pam"].includes(metadata.format) ? { inputFormat: metadata.format.toUpperCase() } : {}),
                                    originalWidth: metadata?.width ?? image.width, originalHeight: metadata?.height ?? image.height,
                                    sceneCount: metadata?.pages ?? 1, sceneIdx: configured.page ?? 0
                                } });
                                await visit?.(image, configured, metadata, checked.size);
                                last = image; processed++; next = iterator.next();
                            }
                            completed = true;
                            return last;
                        } finally { iterator.return?.(); }

                    };
                    const snapshot = path === "-" ? undefined : await snapshots.get(path);
                    if (!source && snapshot && isMpc(await snapshot.encoded.source.read(0, Math.min(20, snapshot.encoded.source.size), io))) {
                        const cache = await snapshots.get(mpcCachePath(path));
                        if (!cache) throw new Error("Missing MPC pixel cache");
                        return consume(mpcSource(await materialize(snapshot.encoded.source), cache.encoded.source));
                    }
                    return source ? await consume(source) : snapshot ? await consume(snapshot.encoded.source) : await read(path, consume);
                }
                catch (error) {
                    signal.throwIfAborted();
                    if (error instanceof CompareInputFailure)
                        throw error;
                    if (!entered || completed || error instanceof FsError)
                        throw new CompareInputFailure(error);
                    throw error;
                }
            },
            async stage(image, path, encoding, scene) {
                if (path === "-") return publishImage(image, path, encoding, undefined, false);
                await stage(image, path, encoding, scene);
            },
            publishPending,
            async stageText(image, path, chunks) {
                const encoded = (async function* () {
                    let size = 0;
                    for await (const chunk of chunks) { size += chunk.length; yield chunk; }
                    return { format: "txt", width: image.width, height: image.height, channels: image.channels, premultiplied: false, size };
                })();
                await snapshots.stage(image, path, { format: "raw" }, encoded);
            },
            async publish(image, path, encoding) {
                const targetWebp = encoding.format === "webp" && encoding.lossless === false && (encoding.webpTargetSize ?? 0) > 0;
                const targetJpeg = encoding.format === "jpeg" && encoding.jpegExtent !== undefined;
                if (!snapshots.size && !targetWebp && !targetJpeg && encoding.format !== "mpc" && ((!isRawCoder(encoding.format) && encoding.format !== "yuv") || path === "-")) return publishImage(image, path, encoding);
                let bytes: Uint8Array | undefined;
                if (path === "-") bytes = await publishImage(image, path, encoding);
                else await stage(image, path, encoding);
                await publishPending();
                return bytes;
            }
        };
        return run(session);
        });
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
}
