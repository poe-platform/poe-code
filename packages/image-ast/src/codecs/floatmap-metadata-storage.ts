import { IntegerTable } from "@poe-code/safe-fs/storage";
import type { RetainedImageMetadata, SharpInputOptions } from "../ast.js";
import { checkLimitInputPixels } from "../limits.js";
import type { ImageByteSource, ImageByteStorage } from "./png-storage.js";
import { SourceBytes } from "./storage-source.js";
import { floatmapFrameSteps } from "./floatmap-sequence.js";
import { isPfmBytes, pfmHeader } from "./pfm.js";
import { isPhmBytes, phmHeader } from "./phm.js";

/** Retain only frame offsets in bounded caller-owned storage, never rasters or comments. */
export async function createFloatmapMetadataReader(source: ImageByteSource, storage: ImageByteStorage, signal: AbortSignal) {
    const reader = new SourceBytes(source, signal, "Floatmap");
    const prefix = await reader.read(0, Math.min(4, source.size));
    const header = isPfmBytes(prefix) ? pfmHeader : isPhmBytes(prefix) ? phmHeader : undefined;
    if (!header) return;
    const index = new IntegerTable(storage), steps = floatmapFrameSteps(source.size, header);
    let next = steps.next(), pages = 0;
    while (!next.done) {
        signal.throwIfAborted();
        if (typeof next.value === "number") next = steps.next(await reader.at(next.value));
        else {
            await index.set(BigInt(pages++), BigInt(next.value.start));
            signal.throwIfAborted();
            next = steps.next();
        }
    }
    // Index storage may lend its buffers; serialize lookups across concurrent page reads.
    let pending: Promise<unknown> = Promise.resolve();
    return (options?: SharpInputOptions): Promise<RetainedImageMetadata> => {
        const result = pending.then(async () => {
            signal.throwIfAborted();
            const page = options?.page ?? 0;
            if (!Number.isSafeInteger(page) || page < 0 || page >= pages) throw new RangeError("Floatmap page out of range");
            const start = Number(await index.get(BigInt(page)));
            signal.throwIfAborted();
            if (!Number.isSafeInteger(start) || start < 0 || start >= source.size) throw new RangeError("Invalid Floatmap frame offset");
            const steps = header(source.size - start);
            let next = steps.next();
            while (!next.done) next = steps.next(await reader.at(start + next.value));
            const metadata = { ...next.value.metadata, size: source.size, ...(options?.page === undefined && pages > 1 ? { pages } : {}) };
            checkLimitInputPixels(metadata.width, metadata.height, options);
            return metadata;
        });
        pending = result.catch(() => {});
        return result;
    };
}
