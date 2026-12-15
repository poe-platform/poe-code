import { IntegerTable } from "@poe-code/safe-fs/storage";
import { defaultRuntime } from "@poe-code/compression";
import type { ImageDelayReader, RetainedImageMetadata, SharpInputOptions } from "../ast.js";
import { checkLimitInputPixels } from "../limits.js";
import type { ImageByteSource, ImageByteStorage } from "./png-storage.js";
import { SourceBytes } from "./storage-source.js";
import { isMiffBytes, miffFrameHeader, miffFrames } from "./miff-input.js";

/** Returns undefined for other formats. Source and index storage stay caller-owned. */
export async function createMiffMetadataReader(source: ImageByteSource, storage: ImageByteStorage, signal: AbortSignal) {
    const reader = new SourceBytes(source, signal, "MIFF");
    if (!isMiffBytes(await reader.read(0, Math.min(14, source.size)))) return;
    // Only source offsets and exact floating-point delays are retained. Profiles
    // and properties are parsed from the selected header, never from other frames.
    const index = new IntegerTable(storage), record = new Uint8Array(16), view = new DataView(record.buffer), io = { signal };
    const steps = miffFrames(source.size);
    let next = steps.next(), pages = 0;
    try {
        while (!next.done) {
            signal.throwIfAborted();
            if (next.value instanceof Uint8Array) {
                await defaultRuntime.yieldTurn(signal);
                next = steps.next();
            } else if ("header" in next.value) {
                view.setFloat64(0, next.value.start, true);
                view.setFloat64(8, next.value.header.metadata.delay![0]!, true);
                const position = storage.allocate(record.length);
                await storage.write(position, record, io);
                await index.set(BigInt(pages++), BigInt(position));
                signal.throwIfAborted();
                next = steps.next();
            } else {
                const { offset, length } = next.value;
                const bytes = length === 1 ? offset < source.size ? Uint8Array.of((await reader.at(offset))!) : new Uint8Array() : length <= 4096 ? await reader.read(offset, length) : await source.read(offset, length, io);
                signal.throwIfAborted();
                if (length > 1) await defaultRuntime.yieldTurn(signal);
                next = steps.next(bytes);
            }
        }
    } finally { steps.return(); }
    // Serialize borrowed index reads, including concurrent delay requests.
    let pending: Promise<unknown> = Promise.resolve();
    const entry = (page: number, active = signal) => {
        const result = pending.then(async () => {
            active.throwIfAborted();
            const position = await index.get(BigInt(page));
            active.throwIfAborted();
            if (position === undefined) throw new RangeError("MIFF page out of range");
            const bytes = await storage.read(Number(position), 16, { signal: active });
            active.throwIfAborted();
            if (bytes.length !== 16) throw new Error("Truncated MIFF index storage");
            const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
            return { start: view.getFloat64(0, true), delay: view.getFloat64(8, true) };
        });
        pending = result.catch(() => {});
        return result;
    };
    const storedDelay: ImageDelayReader = { length: pages, async at(page, options) {
        const active = options?.signal ? AbortSignal.any([signal, options.signal]) : signal;
        active.throwIfAborted();
        if (!Number.isSafeInteger(page) || page < 0 || page >= pages) return;
        return (await entry(page, active)).delay;
    } };
    return async (options?: SharpInputOptions): Promise<RetainedImageMetadata> => {
        signal.throwIfAborted();
        const page = options?.page ?? 0;
        if (!Number.isSafeInteger(page) || page < 0 || page >= pages) throw new RangeError("MIFF page out of range");
        const { start } = await entry(page), reader = new SourceBytes(source, signal, "MIFF");
        const steps = miffFrameHeader(source.size - start);
        let next = steps.next();
        try {
            while (!next.done) {
                const { offset, length } = next.value;
                const bytes = length === 1 ? start + offset < source.size ? Uint8Array.of((await reader.at(start + offset))!) : new Uint8Array() : length <= 4096 ? await reader.read(start + offset, length) : await source.read(start + offset, length, io);
                signal.throwIfAborted();
                if (length > 1) await defaultRuntime.yieldTurn(signal);
                next = steps.next(bytes);
            }
            const { delay: ignoredDelay, ...metadata } = next.value.metadata;
            checkLimitInputPixels(metadata.width, metadata.height, options);
            return { ...metadata, size: source.size, storedDelay, ...(pages > 1 ? { pages } : {}) };
        } finally { steps.return(undefined!); }
    };
}
