import { IntegerTable } from "@poe-code/safe-fs/storage";
import type { ImageMetadata, SharpInputOptions } from "../ast.js";
import { checkLimitInputPixels } from "../limits.js";
import type { ImageByteSource, ImageByteStorage } from "./png-storage.js";
import { SourceBytes } from "./storage-source.js";
import { isTxtBytes, txtSteps } from "./txt.js";

/** Validate every pixel once; retain only metadata in caller-owned, spillable storage. */
export async function createTxtMetadataReader(source: ImageByteSource, storage: ImageByteStorage, signal: AbortSignal) {
    const reader = new SourceBytes(source, signal, "TXT");
    if (!isTxtBytes(await reader.read(0, Math.min(64, source.size)))) return;
    const index = new IntegerTable(storage), encoder = new TextEncoder(), decoder = new TextDecoder(), io = { signal };
    // An undefined page emits every header without constructing any raster samples.
    const steps = txtSteps(source.size, undefined);
    let next = steps.next(), pages = 0, largest = { width: 0, height: 0 };
    try {
        while (!next.done) {
            signal.throwIfAborted();
            const step = next.value;
            if (step.kind === "read") { next = steps.next(await reader.at(step.position)); continue; }
            if (step.kind === "header") {
                const bytes = encoder.encode(JSON.stringify(step.metadata)), record = new Uint8Array(4 + bytes.length);
                new DataView(record.buffer).setUint32(0, bytes.length, true);
                record.set(bytes, 4);
                const position = storage.allocate(record.length);
                await storage.write(position, record, io);
                signal.throwIfAborted();
                await index.set(BigInt(pages++), BigInt(position));
                signal.throwIfAborted();
                if (step.metadata.width * step.metadata.height > largest.width * largest.height) largest = step.metadata;
            }
            next = steps.next();
        }
    } finally { steps.return(undefined!); }
    // Borrowed storage buffers and the index cache must not race across lookups.
    let pending: Promise<unknown> = Promise.resolve();
    return (options?: SharpInputOptions): Promise<ImageMetadata> => {
        const result = pending.then(async () => {
            signal.throwIfAborted();
            const page = options?.page ?? 0;
            if (!Number.isSafeInteger(page) || page < 0 || page >= pages) throw new Error("TXT page is out of range");
            // TXT applies pixel limits to every frame, including unselected frames.
            checkLimitInputPixels(largest.width, largest.height, options);
            const position = Number(await index.get(BigInt(page)));
            signal.throwIfAborted();
            const header = await storage.read(position, 4, io);
            signal.throwIfAborted();
            if (header.length !== 4) throw new Error("Truncated TXT index storage");
            const length = new DataView(header.buffer, header.byteOffset, 4).getUint32(0, true);
            const bytes = await storage.read(position + 4, length, io);
            signal.throwIfAborted();
            if (bytes.length !== length) throw new Error("Truncated TXT index storage");
            const metadata: ImageMetadata = JSON.parse(decoder.decode(bytes));
            return { ...metadata, ...(pages > 1 ? { pages } : {}) };
        });
        pending = result.catch(() => {});
        return result;
    };
}
