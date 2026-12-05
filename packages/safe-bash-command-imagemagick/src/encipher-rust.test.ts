import { expect, it, vi } from "vitest";
import { RustAes } from "safe-bash-checksum-engine/aes";
import type { ImageMetadata } from "@poe-code/image-ast/portable";
import { encipherPixelSteps } from "./encipher-kernel.js";

const image: ImageMetadata = { format: "png", width: 5003, height: 2, space: "srgb", channels: 4, depth: "uchar", density: 72, hasAlpha: true };

it("reuses and releases one Rust AES key across bounded image rows", () => {
  const cipher = vi.spyOn(RustAes.prototype, "xorCtr"), key = new Uint8Array(64).fill(7), saved = key.slice();
  const steps = encipherPixelSteps(image, key);
  try {
    let step = steps.next(), reads = 0, writes = 0;
    while (!step.done) {
      if (step.value?.kind === "read") {
        reads++; expect(step.value.length).toBeLessThanOrEqual(16384);
        step = steps.next(new Uint8Array(step.value.length).fill(197));
      } else { if (step.value?.kind === "write") writes++; step = steps.next(); }
    }
    expect(reads).toBe(4); expect(writes).toBe(4); expect(cipher).toHaveBeenCalledTimes(4);
    expect(new Set(cipher.mock.contexts).size).toBe(1);
    const aes = cipher.mock.contexts[0]; expect(aes).toBeInstanceOf(RustAes);
    if (aes instanceof RustAes) expect(() => aes.xorZipCtr(new Uint8Array())).toThrow("destroyed");
    expect(key).toEqual(saved);
  } finally { steps.return(); cipher.mockRestore(); }
});

it.each(["return", "throw", "truncate"])("releases the Rust image cipher on generator %s", mode => {
  const destroyed = vi.spyOn(RustAes.prototype, "destroy"), key = new Uint8Array(20).fill(11);
  const steps = encipherPixelSteps(image, key), reason = new Error("stop reading pixels");
  try {
    expect(steps.next().done).toBe(false);
    expect(steps.next().value).toMatchObject({ kind: "read" });
    if (mode === "return") steps.return();
    else if (mode === "throw") expect(() => steps.throw(reason)).toThrow(reason);
    else expect(() => steps.next()).toThrow("Truncated encipher pixels");
    expect(destroyed).toHaveBeenCalledTimes(1);
    const aes = destroyed.mock.contexts[0]; expect(aes).toBeInstanceOf(RustAes);
    if (aes instanceof RustAes) expect(() => aes.xorZipCtr(new Uint8Array())).toThrow("destroyed");
    expect(key).toEqual(new Uint8Array(20).fill(11));
  } finally { steps.return(); destroyed.mockRestore(); }
});
