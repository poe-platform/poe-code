import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { PagedStorage } from "@poe-code/safe-fs/storage";
import { decodePngImage, encodePngImage, readPngMetadata } from "./png.js";
import { decodePngToStorage, readPngMetadataFromSource } from "./png-storage.js";
import { gammaChunk, iccChunk, makeChunk } from "./png-chunks.js";

const profile = decodePngImage(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAABbmlDQ1Bwcm9mAAB4nHWRvUtCURjGf1phpOFQQ0SDQ0WDQiREbWWDi4SYQVaLXq8aqF3uVUJag5YGoSFq6WvoP6g1aC0IgiKIaG7sawm5vUcFJeoczn1/PPc8L+99Ljgjea1gdc5AoVgyY+GQbymx7HO94sYle5pgUrOM2Wg0wr/r6x6HqncB1ev/e38ud1q3NHB0C09qhlkSlmmIbJQMxTvC/VoumRY+EvabMqDwtdJTDX5RnG3wh2IzHpsDp+rpy7Zxqo21nFkQHhMeLuTLWnMe9SUevbi4IHVQzhAWMcKE8JGizBp5SgSkFiWzv33jdd886+LR5GlQwRRHlpx4/aKWpasuNSO6LjtPReX+O08rE5xodPeEoOvZtt9HwLULtaptfx/bdu0EOp7gstjyr0tOU5+iV1va8CF4t+D8qqWl9uBiGwYejaSZrEsdcpyZDLydQW8C+m6hZ6WRVfM9pw8Q35RfdAP7BzAq972rP1o3aDPL8cLqAAAADElEQVR4nGMQVDIGAACuAGcVHqFfAAAAAElFTkSuQmCC", "base64")).icc!;

for (const depth of [8, 16] as const) {
  it.each(["linear", "srgb", "icc", "ordinary", "absent", "invalid-srgb", "late-srgb", "bad-crc-srgb"])(`preserves ${depth}-bit RGB samples and honors color interpretation: %s`, async variant => {
    const rgba = Uint8Array.of(32, 64, 128, 192);
    const data16 = Uint16Array.of(8193, 16385, 32769, 49153);
    const original = encodePngImage({ width: 1, height: 1, data: rgba, ...(depth === 16 ? { data16 } : {}) }, { pngBitDepth: depth });
    const gamma = variant === "ordinary" ? 0.45455 : 1;
    const srgb = makeChunk("sRGB", Uint8Array.of(variant === "invalid-srgb" ? 4 : 0));
    if (variant === "bad-crc-srgb") srgb[srgb.length - 1] = srgb[srgb.length - 1]! ^ 1;
    const bytes = Buffer.concat([original.subarray(0, 33),
      ...(variant === "absent" ? [] : [gammaChunk(gamma)]),
      ...(["srgb", "invalid-srgb", "bad-crc-srgb"].includes(variant) ? [srgb] : []),
      ...(variant === "icc" ? [iccChunk(profile)] : []),
      original.subarray(33, -12), ...(variant === "late-srgb" ? [srgb] : []), original.subarray(-12)]);
    const signal = new AbortController().signal;
    const source = { size: bytes.length, async read(position: number, length: number) { return bytes.subarray(position, position + length); } };
    const fixtureFs1 = createMemoryFuseFileSystem();
    onTestFinished(() => fixtureFs1.destroy());
    const storage = new PagedStorage({ fs: fixtureFs1, cwd: "/", env: {}, signal }, 1);
    try {
      const decoded = decodePngImage(bytes);
      const stored = await decodePngToStorage(source, storage, signal);
      const linear = ["linear", "invalid-srgb", "late-srgb", "bad-crc-srgb"].includes(variant);
      for (const image of [readPngMetadata(bytes), await readPngMetadataFromSource(source, signal), decoded, stored]) {
        expect(image.renderingIntent).toBe(variant === "srgb" ? "Perceptual" : "Undefined");
        expect(image.gamma).toBe(variant === "absent" ? undefined : gamma);
        if (linear) expect(image).toHaveProperty("magickColorspace", "RGB");
        else expect(image).not.toHaveProperty("magickColorspace");
      }
      const control = decodePngImage(original);
      expect(decoded.data).toEqual(control.data);
      expect(decoded.data16).toEqual(control.data16);
      expect(await storage.read(stored.position, 4)).toEqual(control.data);
      if (depth === 16) {
        const samples = await storage.read(stored.storedData16!.position, 8);
        expect(new Uint16Array(samples.buffer, samples.byteOffset, 4)).toEqual(control.data16);
      }
      expect(decoded.icc).toEqual(variant === "icc" ? profile : undefined);
      expect(stored.icc).toEqual(decoded.icc);
    } finally { await storage.close(); }
  });
}
