import { expect, it } from "vitest";

import { edgePixelSteps } from "./edge-kernel.js";

const image = { width: 1025, height: 1, hasAlpha: true, space: "srgb" } as const;

it.each([false, true])("accounts for the fractional edge span and releases it (cancel=%s)", cancel => {
    let live = 0, writes = 0;
    const steps = edgePixelSteps(image, 1, undefined, "edge", undefined, false, undefined, false, {
        reserve(bytes) {
            live += bytes;
            return () => { live -= bytes; };
        }
    });
    try {
        let next = steps.next();
        while (!next.done) {
            const request = next.value;
            if (request?.kind === "write" && request.evaluate) {
                writes++;
                expect(live).toBeGreaterThanOrEqual(request.data.byteLength);
                expect(live).toBeLessThan(image.width * image.height * 32);
                if (cancel) break;
            }
            next = steps.next(request?.kind === "read"
                ? new Uint8Array(request.evaluate ? 0 : request.length).fill(255) : undefined);
        }
    } finally {
        steps.return();
    }
    expect(writes).toBe(cancel ? 1 : 2);
    expect(live).toBe(0);
});

it("refuses fractional edge memory before processing pixels", () => {
    const sentinel = new Error("edge memory refused");
    const steps = edgePixelSteps(image, 1, undefined, "edge", undefined, false, undefined, false, {
        reserve() { throw sentinel; }
    });
    expect(() => steps.next()).toThrow(sentinel);
});
