import type { MagickResourceLimits } from "./resource-limits.js";
import { yieldTurn, runYieldCheckpoint } from "safe-bash-contracts/yield";
import { PagedStorage, type PagedStorageCache, type PagedStorageContext } from "@poe-code/safe-fs/storage";

/** Read-only pixel planes keep their source samples instead of copying whole rasters. */
export class PixelStorage extends PagedStorage {
    resources?: MagickResourceLimits;
    private allocatedBytes = 0;
    private readonly planes: { start: number; end: number; read: (offset: number, length: number) => Promise<Uint8Array> }[] = [];
    private readonly lifetime = new AbortController();
    private readonly readSignal: AbortSignal;
    private readonly callerSignal: AbortSignal;

    constructor(context: PagedStorageContext, maxPages?: number, cache?: PagedStorageCache) {
        super(context, maxPages, cache);
        this.callerSignal = context.signal;
        this.readSignal = AbortSignal.any([context.signal, this.lifetime.signal]);
    }

    override allocate(length: number): number {
        runYieldCheckpoint(this.callerSignal);
        this.resources?.checkStorage(this.allocatedBytes + length);
        const position = super.allocate(length);
        this.allocatedBytes += length;
        return position;
    }

    derive(length: number, read: (offset: number, length: number) => Promise<Uint8Array>): number {
        const start = this.allocate(length);
        this.planes.push({ start, end: start + length, read });
        return start;
    }

    private planeAt(position: number) {
        let low = 0, high = this.planes.length;
        while (low < high) {
            const middle = Math.floor((low + high) / 2);
            if (this.planes[middle]!.end <= position) low = middle + 1;
            else high = middle;
        }
        return this.planes[low];
    }

    override async read(position: number, length: number): Promise<Uint8Array> {
        this.readSignal.throwIfAborted();
        runYieldCheckpoint(this.callerSignal);
        this.resources?.checkTime();
        const plane = this.planeAt(position);
        if (!plane || position + length <= plane.start) return super.read(position, length);
        if (!Number.isSafeInteger(position) || !Number.isSafeInteger(length) || length < 0 || length > 16384 || position < plane.start || position + length > plane.end)
            throw new RangeError("Invalid derived pixel range");
        // Derived views can nest: keep each output and its working sample/copy
        // spans admitted while child views evaluate their own source pixels.
        const release = this.memoryBudget?.reserve(length + 3 * 16384);
        try {
            await yieldTurn(this.callerSignal);
            const bytes = await plane.read(position - plane.start, length);
            this.readSignal.throwIfAborted();
            if (bytes.length !== length) throw new RangeError("Incomplete derived pixel range");
            return bytes;
        } finally { release?.(); }
    }

    override async write(position: number, bytes: Uint8Array): Promise<void> {
        runYieldCheckpoint(this.callerSignal);
        this.resources?.checkTime();
        const plane = this.planeAt(position);
        if (plane && position + bytes.length > plane.start) throw new Error("Derived pixel planes are read-only");
        await super.write(position, bytes);
    }

    override async close(): Promise<void> {
        this.lifetime.abort();
        this.planes.length = 0;
        await super.close();
    }
}
