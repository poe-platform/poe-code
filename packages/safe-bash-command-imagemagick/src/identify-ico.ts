import type { ImageByteSource, ImageByteStorage } from "@poe-code/image-ast/portable";

/** Retain only the validated ICO/CUR directory in the owned input's paged storage. */
export async function retainIdentifyIcoDirectory(source: ImageByteSource, storage: ImageByteStorage, signal: AbortSignal, pages: number): Promise<ImageByteSource> {
    const length = 6 + pages * 16, io = { signal };
    const base = storage.allocate(length);
    for (let position = 0; position < length; position += 4096) {
        signal.throwIfAborted();
        const count = Math.min(4096, length - position), bytes = await source.read(position, count, io);
        signal.throwIfAborted();
        if (bytes.length !== count) throw new Error("Truncated ICO directory");
        await storage.write(base + position, bytes, io);
    }
    signal.throwIfAborted();
    return { size: source.size, async read(position, count) {
        signal.throwIfAborted();
        if (!Number.isSafeInteger(position) || !Number.isSafeInteger(count) || position < 0 || count < 0 || position + count > source.size)
            throw new RangeError("Invalid ICO source range");
        if (position >= length) return source.read(position, count, io);
        const head = Math.min(count, length - position);
        if (head === count && count <= 16384) {
            const bytes = await storage.read(base + position, count, io);
            signal.throwIfAborted();
            return bytes;
        }
        const bytes = new Uint8Array(count);
        for (let offset = 0; offset < head; offset += 16384) {
            bytes.set(await storage.read(base + position + offset, Math.min(16384, head - offset), io), offset);
            signal.throwIfAborted();
        }
        if (count > head) bytes.set(await source.read(position + head, count - head, io), head);
        signal.throwIfAborted();
        return bytes;
    } };
}
