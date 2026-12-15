import type { ImageMetadata, RetainedImageMetadata } from "@poe-code/image-ast/portable";
import type { PagedStorage } from "@poe-code/safe-fs/storage";

/** Keep admitted MNG metadata, with frame delays in the owned input's bounded storage. */
export async function retainIdentifyMngMetadata(metadata: ImageMetadata, storage: PagedStorage, signal: AbortSignal): Promise<RetainedImageMetadata> {
    const { delay = [], ...result } = metadata;
    const length = delay.length, position = storage.allocate(length * 8);
    const bytes = new Uint8Array(Math.min(length * 8, 16384)), view = new DataView(bytes.buffer);
    for (let start = 0; start < length; start += bytes.length / 8) {
        signal.throwIfAborted();
        const count = Math.min(bytes.length / 8, length - start);
        for (let index = 0; index < count; index++) view.setFloat64(index * 8, delay[start + index]!, true);
        await storage.write(position + start * 8, bytes.subarray(0, count * 8));
    }
    signal.throwIfAborted();
    return { ...result, storedDelay: { length, async at(index, options) {
        signal.throwIfAborted();
        options?.signal?.throwIfAborted();
        if (!Number.isSafeInteger(index) || index < 0 || index >= length) return undefined;
        const bytes = await storage.read(position + index * 8, 8);
        signal.throwIfAborted();
        options?.signal?.throwIfAborted();
        return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getFloat64(0, true);
    } } };
}
