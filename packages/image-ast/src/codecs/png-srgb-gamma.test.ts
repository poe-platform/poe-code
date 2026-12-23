import { expect, it } from "vitest";
import { makeChunk } from "./png-chunks.js";
import { encodePngImage, readPngMetadata } from "./png.js";
import { readPngMetadataFromSource } from "./png-storage.js";

it.each(["absent", "valid", "intent", "crc", "late", "gamma-before", "gamma-after"])(
  "initializes PNG working gamma from an sRGB declaration: %s", async variant => {
    const png = encodePngImage({ width: 1, height: 1, data: Uint8Array.of(17, 34, 51, 128) });
    const srgb = variant === "absent" ? new Uint8Array() : makeChunk("sRGB", Uint8Array.of(variant === "intent" ? 4 : 0));
    if (variant === "crc") srgb[srgb.length - 1] = srgb[srgb.length - 1]! ^ 1;
    const gamma = makeChunk("gAMA", Uint8Array.of(0, 0, 234, 96)); // 0.6
    const offset = variant === "late" ? png.length - 12 : 33;
    const bytes = Buffer.concat([png.subarray(0, offset),
      ...(variant === "gamma-before" ? [gamma] : []), srgb,
      ...(variant === "gamma-after" ? [gamma] : []), png.subarray(offset)]);
    const streamed = await readPngMetadataFromSource({ size: bytes.length,
      async read(position, length) { return bytes.subarray(position, position + length); }
    }, new AbortController().signal);
    for (const metadata of [readPngMetadata(bytes), streamed]) {
      expect(metadata.gamma).toBe(variant.startsWith("gamma-") ? 0.6 : variant === "valid" ? 0.45455 : undefined);
      if (variant === "valid") expect(metadata.properties?.["png:gAMA"]).toBeUndefined();
    }
  }
);
