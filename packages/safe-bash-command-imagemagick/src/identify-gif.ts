import { yieldTurn } from "safe-bash-contracts/yield";
import { readImageMetadataFromSource, type ImageByteSource, type ImageByteStorage, type RetainedImageMetadata, type SharpInputOptions } from "@poe-code/image-ast/portable";

/** Retain frame ranges and disposal; encoded data stays in the invocation's owned source. */
export async function indexIdentifyGif(source: ImageByteSource, storage: ImageByteStorage, signal: AbortSignal, metadata: RetainedImageMetadata) {
    const io = { signal };
    const header = await source.read(0, 13, io);
    const start = 13 + (header[10]! & 128 ? 3 * (1 << ((header[10]! & 7) + 1)) : 0);
    const prefix = await source.read(0, Math.min(start, source.size), io);
    const pages = metadata.pages ?? 1;
    const index = storage.allocate(pages * 17);
    const record = new Uint8Array(17), view = new DataView(record.buffer);
    let work = 0;
    const byte = async (at: number) => {
        signal.throwIfAborted();
        if (++work % 16384 === 0) await yieldTurn(signal);
        return at < source.size ? (await source.read(at, 1, io))[0]! : 0;
    };
    const skip = async (at: number) => {
        while (at < source.size) {
            const length = await byte(at++);
            if (!length) break;
            at += length;
        }
        return at;
    };
    let at = start, begin = start, frames = 0, disposal = 0;
    while (at < source.size) {
        const intro = await byte(at++);
        if (intro === 59) break;
        if (intro === 33) {
            const label = await byte(at++);
            if (label === 249) {
                const length = await byte(at);
                // Like delay, disposal survives absent GCEs; any new GCE replaces it.
                disposal = length > 0 ? ((await byte(at + 1)) >>> 2) & 7 : 0;
            }
            at = await skip(at);
        }
        else if (intro === 44) {
            if (at + 9 > source.size) break;
            const flags = await byte(at + 8);
            at += 9 + (flags & 128 ? 3 * (1 << ((flags & 7) + 1)) : 0);
            at = await skip(at + 1);
            view.setFloat64(0, begin, true);
            view.setFloat64(8, Math.min(at, source.size), true);
            record[16] = disposal;
            await storage.write(index + frames++ * 17, record, io);
            begin = at;
        }
    }
    return async (page: number, options: SharpInputOptions): Promise<RetainedImageMetadata & { readonly disposal?: number }> => {
        signal.throwIfAborted();
        if (page >= frames) return metadata;
        const entry = await storage.read(index + page * 17, 17, io);
        const range = new DataView(entry.buffer, entry.byteOffset, entry.byteLength);
        const begin = range.getFloat64(0, true), length = range.getFloat64(8, true) - begin;
        const disposal = entry[16]!;
        // The existing parser sees the original global palette and this frame's
        // extensions, local palette and descriptor. No other frame is rescanned.
        const frame: ImageByteSource = { size: prefix.length + length, async read(position, count) {
            signal.throwIfAborted();
            const bytes = new Uint8Array(count);
            const head = position < prefix.length ? Math.min(count, prefix.length - position) : 0;
            if (head) bytes.set(prefix.subarray(position, position + head));
            if (count > head) bytes.set(await source.read(begin + position + head - prefix.length, count - head, io), head);
            return bytes;
        } };
        const { storedDelay: ignoredDelay, loop: ignoredLoop, ...result } = await readImageMetadataFromSource(frame, signal, { ...options, page: 0 }, storage);
        return { ...result, disposal, ...(metadata.storedDelay ? { storedDelay: metadata.storedDelay } : {}), pages, size: source.size, ...(metadata.loop === undefined ? {} : { loop: metadata.loop }) };
    };
}
