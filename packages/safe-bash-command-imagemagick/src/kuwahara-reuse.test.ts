import { createHash } from "node:crypto";
import { expect, it, onTestFinished, vi } from "vitest";
import { kuwaharaPixelSteps } from "./kuwahara-kernel.js";

it.each([1, 2, 3])("reuses overlapping radius %s quadrants without rescanning every output", radius => {
    const width = 17, height = 13;
    const pixels = Uint8Array.from({ length: width * height * 4 }, (_, i) => i % 4 === 3 ? 255 : (i * 37 + Math.floor(i / 11)) % 256);
    const steps = kuwaharaPixelSteps({ width, height, space: "srgb" }, { width: radius, height: 0 }, { r: 0, g: 0, b: 0, a: 255 }, "edge", undefined, "nearest");
    const output = createHash("sha256");
    let work = 0, next = steps.next();
    while (!next.done) {
        const request = next.value;
        if (!request) { work++; next = steps.next(); }
        else if (request.kind === "read") next = steps.next(pixels.subarray(request.position, request.position + request.length));
        else { output.update(request.data); next = steps.next(); }
    }
    expect(output.digest("hex")).toBe([
        "52b0666f40f0fc293fe4cd593f37ff4e3b213deadce3fdcdd97c29c9a132a8a5",
        "9cb343acdc550cf1b4b3816e3c210f8b2340a38792327c0437f4db6a48e7a5cc",
        "77e1a7febdf8ff87a86c4fe0b0f379014084ad5fdebaf0f31cc12671e32d2f52",
    ][radius - 1]);
    // Fewer than half the original two scans of four quadrants per pixel,
    // including the blur and output checkpoints. No wall-clock threshold.
    expect(work).toBeLessThan(width * height * 4 * (radius + 1) ** 2);
});

// Exact outputs recorded before variance reuse, including virtual corners and eviction.
it.each([
    { width: 17, height: 13, radius: 0, method: "edge", hash: "d6db9034b00884b426cd7f05d4558336ae84e0bac4d0c3875784144fe2be60b3" },
    { width: 17, height: 13, radius: 3, method: "tile", hash: "e7463e75d56c7acb81d9db805998f12349415cd99f07dd199fd8a25a7191cabd" },
    { width: 17, height: 13, radius: 3, method: "mirror", hash: "5fc8125666dc56817b30ae97b5f159820233e6714487c948792cb869e291d8d8" },
    { width: 17, height: 13, radius: 3, method: "background", hash: "f3e87eea36582da6f7917b7fc9fd3b9de1a33aa168433ebe6a1ed2d593a72d77" },
    { width: 17, height: 13, radius: 3, method: "transparent", hash: "a654ad13b8d843b236abc520476df2b2a73c15defc0d017e9bff26f351bf9cca" },
    { width: 2053, height: 3, radius: 3, method: "tile", hash: "ff3d11763f2019f8a9e7269e0240e474189d22ceba09409d01166a20dad136b8" },
    { width: 2, height: 3, radius: 4, method: "mirror", hash: "f682120b4d0db91b884c9c6aaba1a33eec07c76d06f29f1a70d9f0ae5e82d676" },
] as const)("preserves $method edges at $width x $height, radius $radius", ({ width, height, radius, method, hash }) => {
    const pixels = Uint8Array.from({ length: width * height * 4 }, (_, i) => i % 4 === 3 ? 255 : (i * 37 + Math.floor(i / 11)) % 256);
    const steps = kuwaharaPixelSteps({ width, height, space: "srgb" }, { width: radius, height: 0 }, { r: 11, g: 37, b: 63, a: 127 }, method, undefined, "nearest");
    const output = createHash("sha256");
    let next = steps.next();
    while (!next.done) {
        const request = next.value;
        if (!request || request.kind === "write") {
            if (request) output.update(request.data);
            next = steps.next();
        } else next = steps.next(pixels.subarray(request.position, request.position + request.length));
    }
    expect(output.digest("hex")).toBe(hash);
});

it.each(["complete", "cancel", "read failure"])("releases bounded quadrant storage on %s", outcome => {
    const release = vi.fn(), reserve = vi.fn(() => release);
    const steps = kuwaharaPixelSteps({ width: 2053, height: 3, space: "srgb" }, { width: 3, height: 0 }, { r: 0, g: 0, b: 0, a: 255 }, "edge", undefined, "nearest", undefined, { reserve });
    let next = steps.next();
    expect(reserve).toHaveBeenCalledExactlyOnceWith(64 * 1024);
    while (!next.done) {
        const request = next.value;
        if (request?.kind === "read") {
            if (outcome === "cancel") { steps.return(); break; }
            if (outcome === "read failure") { expect(() => steps.next(new Uint8Array())).toThrow("Truncated Kuwahara pixels"); break; }
            next = steps.next(new Uint8Array(request.length).fill(255));
        } else next = steps.next();
    }
    expect(release).toHaveBeenCalledTimes(1);
});

it("refuses quadrant storage before reading or writing pixels", () => {
    const reason = new Error("quadrant cache refused");
    const steps = kuwaharaPixelSteps({ width: 17, height: 13, space: "srgb" }, { width: 3, height: 0 }, { r: 0, g: 0, b: 0, a: 255 }, "edge", undefined, "nearest", undefined, { reserve() { throw reason; } });
    expect(() => steps.next()).toThrow(reason);
});

it("preserves fresh random virtual samples and their evaluation order", () => {
    const pixels = Uint8Array.from({ length: 17 * 13 * 4 }, (_, i) => i % 4 === 3 ? 255 : (i * 37 + Math.floor(i / 11)) % 256);
    let randomCalls = 0;
    const random = vi.spyOn(Math, "random").mockImplementation(() => ((++randomCalls * 37) % 101) / 101);
    onTestFinished(() => random.mockRestore());
    const steps = kuwaharaPixelSteps({ width: 17, height: 13, space: "srgb" }, { width: 3, height: 1 }, { r: 0, g: 0, b: 0, a: 255 }, "random", undefined, "nearest");
    const output = createHash("sha256");
    let next = steps.next();
    while (!next.done) {
        const request = next.value;
        if (!request || request.kind === "write") {
            if (request) output.update(request.data);
            next = steps.next();
        } else next = steps.next(pixels.subarray(request.position, request.position + request.length));
    }
    expect(randomCalls).toBe(11672);
    expect(output.digest("hex")).toBe("c93f02adac65afe866d5483dc6c24c9927b501b4e38a0c3238a5958cb561bffa");
});
