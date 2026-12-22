import { expect, it, vi } from "vitest";
import { encodeSgiFromStorage } from "./sgi-output.js";

for (const outcome of ["complete", "truncated", "cancelled", "memory"] as const) {
    it(`bounds high-depth storage transfers and releases reservations when ${outcome}`, async () => {
        const width = 4097, height = 2, position = 13;
        const pixels = Uint16Array.from({ length: width * height * 4 }, (_, i) => (271 + i * 5217) % 65536);
        // The storage view deliberately begins at an odd address.
        const backing = new Uint8Array(position + pixels.byteLength);
        backing.set(new Uint8Array(pixels.buffer), position);
        const controller = new AbortController(), reason = new Error("SGI refused");
        let live = 0;
        const storage = {
            allocate: vi.fn(() => { throw new Error("unexpected allocation"); }),
            write: vi.fn(async () => { throw new Error("unexpected write"); }),
            read: vi.fn(async (offset: number, length: number, options?: { signal?: AbortSignal }) => {
                expect(options?.signal).toBe(controller.signal);
                expect(length).toBeLessThanOrEqual(32768);
                expect(offset).toBeGreaterThanOrEqual(position);
                expect(offset + length).toBeLessThanOrEqual(backing.length);
                if (outcome === "cancelled") controller.abort(reason);
                return backing.subarray(offset, offset + length - (outcome === "truncated" ? 1 : 0));
            }),
            memoryBudget: { reserve(bytes: number) {
                if (outcome === "memory") throw reason;
                live += bytes;
                return () => { live -= bytes; };
            } }
        };
        const image = { width, height, position: 0, storedData16: { position, length: pixels.byteLength }, format: "raw", space: "srgb", channels: 4, depth: "ushort", density: 72, hasAlpha: true } as const;
        const chunks: Uint8Array[] = [];
        const consume = async () => {
            for await (const chunk of encodeSgiFromStorage(image, storage, controller.signal)) {
                expect(live).toBeGreaterThan(0);
                expect(chunk.length).toBeLessThanOrEqual(8192);
                chunks.push(chunk);
            }
        };
        if (outcome === "complete") {
            await consume();
            expect(storage.read).toHaveBeenCalledTimes(16);
            const bytes = Buffer.concat(chunks);
            expect(bytes.length).toBe(512 + width * height * 8);
            expect(bytes[3]).toBe(2);
            expect(bytes.readUInt32BE(16)).toBe(65535);
            for (let channel = 0; channel < 4; channel++) for (let y = 0; y < height; y++) {
                for (const x of [0, 4095, 4096]) {
                    expect(bytes.readUInt16BE(512 + ((channel * height + height - 1 - y) * width + x) * 2)).toBe(pixels[(y * width + x) * 4 + channel]);
                }
            }
        } else if (outcome === "truncated") await expect(consume()).rejects.toThrow("Truncated SGI pixel storage");
        else await expect(consume()).rejects.toBe(reason);
        expect(live).toBe(0);
        expect(storage.allocate).not.toHaveBeenCalled();
        expect(storage.write).not.toHaveBeenCalled();
        if (outcome === "memory") expect(storage.read).not.toHaveBeenCalled();
        else if (outcome !== "complete") expect(storage.read).toHaveBeenCalledTimes(1);
    });
}
