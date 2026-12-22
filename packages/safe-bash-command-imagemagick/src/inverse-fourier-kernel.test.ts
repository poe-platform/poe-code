import { expect, it, vi } from "vitest";
import { inverseFourierPixelSteps } from "./inverse-fourier.js";

it.each([4, 6, 8])("inverts independent RGB spectra with signed spatial samples (%i square)", size => {
    const source = Float64Array.from({ length: size * size * 4 }, (_, i) => i % 4 === 3 ? 255 : ((i * 19 + 7) % 43 - 21) / 4);
    // Direct DFT is deliberately independent of the production separable transform.
    const inputs = [new Float64Array(source.length), new Float64Array(source.length)];
    for (let v = 0; v < size; v++) for (let u = 0; u < size; u++) for (let c = 0; c < 3; c++) {
        const target = (((v + size / 2) % size) * size + (u + size / 2) % size) * 4 + c;
        for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
            const angle = -2 * Math.PI * (u * x + v * y) / size, value = source[(y * size + x) * 4 + c]! / (size * size);
            inputs[0]![target]! += value * Math.cos(angle);
            inputs[1]![target]! += value * Math.sin(angle);
        }
    }
    for (const normalize of [false, true]) {
        const images = inputs.map(() => ({ width: size, height: size, hasAlpha: false, space: "srgb" as const }));
        const steps = inverseFourierPixelSteps(images, false, normalize), output = new Float64Array(source.length);
        let next = steps.next();
        while (!next.done) {
            const request = next.value;
            if (request?.kind === "read") {
                const samples = request.evaluate ? inputs[request.image!]!.slice(request.position, request.position + request.length) : new Float64Array();
                next = steps.next(new Uint8Array(samples.buffer));
            } else {
                if (request?.kind === "write" && request.evaluate) output.set(new Float64Array(request.data.slice().buffer), request.position);
                next = steps.next();
            }
        }
        for (let i = 0; i < source.length; i++) expect(output[i]).toBeCloseTo(source[i]! / (normalize && i % 4 !== 3 ? size * size : 1), 10);
    }
});

it("admits scratch before allocation and releases it on cancellation", () => {
    const images = [{ width: 256, height: 256, hasAlpha: false, space: "srgb" as const }, { width: 256, height: 256, hasAlpha: false, space: "srgb" as const }];
    const release = vi.fn(), reserve = vi.fn((_bytes: number) => release);
    const steps = inverseFourierPixelSteps(images, false, false, { reserve });
    expect(steps.next()).toEqual({ done: false, value: undefined });
    expect(reserve).toHaveBeenCalledOnce();
    expect(reserve.mock.calls[0]![0]).toBeGreaterThanOrEqual(256 * 256 * 4 * 16);
    steps.return();
    expect(release).toHaveBeenCalledOnce();
    const reason = new Error("scratch refused");
    const refused = inverseFourierPixelSteps(images, false, false, { reserve() { throw reason; } });
    expect(() => refused.next()).toThrow(reason);
});

it("yields throughout arithmetic after the frequency inputs have been read", () => {
    const size = 64, image = { width: size, height: size, hasAlpha: false, space: "srgb" as const };
    const steps = inverseFourierPixelSteps([image, image], false, false);
    let next = steps.next(), checkpoints = 0, reads = 0;
    while (!next.done) {
        const request = next.value;
        if (request?.kind === "write") break;
        if (request?.kind === "read") {
            reads++;
            checkpoints = 0;
            next = steps.next(new Uint8Array(request.evaluate ? 32 : 0));
        } else { checkpoints++; next = steps.next(); }
    }
    expect(reads).toBeGreaterThan(0);
    expect(checkpoints).toBeGreaterThan(size * 6);
    steps.return();
});
