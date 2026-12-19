import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { blurPixelSteps } from "./blur-kernel.js";

it.each([
    [5, "3f6f43eb4e3f482815a08dcbf506295915e230fc13da188007d2bc94dae36960"],
    [20, "a72af4a7c3aef4778ecf61936cce529bb79e55bda88fef0ac034a3c02aedd9f1"],
    [28, "9659258bc25e40827a52b30693bf108b8871373e9a4e8c7addf898155a6a7612"],
] as const)("reuses horizontal rows for sigma %s without changing translucent pixels", (sigma, hash) => {
    const width = 3, height = 48;
    const source = Uint8Array.from({ length: width * height * 4 }, (_, i) => (i * 29 + 17) % 256);
    const output = new Uint8Array(source.length);
    const steps = blurPixelSteps({ width, height, space: "srgb" }, { width: 0, height: sigma }, false);
    let result = steps.next(), reads = 0;
    while (!result.done) {
        const request = result.value;
        if (request?.kind === "read") {
            reads++;
            result = steps.next(new Uint8Array(Uint16Array.from(source.subarray(request.position, request.position + request.length), value => value * 257).buffer));
        } else {
            if (request?.kind === "write" && request.highDepth) {
                output.set(Uint8Array.from(new Uint16Array(request.data.slice().buffer), value => Math.round(value / 257)), request.position);
            }
            result = steps.next();
        }
    }
    // Recorded from the original kernel, including premultiplied alpha rounding.
    expect(createHash("sha256").update(output).digest("hex")).toBe(hash);
    expect(reads).toBe(height);
});
