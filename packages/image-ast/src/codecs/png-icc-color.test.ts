import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { inflateSync } from "node:zlib";
import { expect, it, onTestFinished } from "vitest";
import type { RgbaImage } from "../ast.js";
import { decodePngImage, encodePngImage } from "./png.js";
import { encodePngFromStorage } from "./png-storage.js";
import profiles from "./png-icc-color-fixtures.json" with { type: "json" };

// Unmodified Artifex profiles from ImageMagick 7.1.2-35 recordings.
// Native omits GRAY on RGB PNG and RGB on grayscale PNG, with these warnings.
for (const stored of [false, true]) for (const depth of [8, 16] as const) {
  for (const profile of ["gray.icc", "srgb.icc"] as const) {
    it.each([undefined, 0, 2, 3, 4, 6] as const)(`checks ${profile} against encoded color type %s, depth=${depth}, stored=${stored}`, async color => {
      const icc = new Uint8Array(Buffer.from(profiles[profile], "base64"));
      const data = Uint8Array.of(32, 32, 32, 64, 127, 127, 127, 128);
      const data16 = Uint16Array.from(data, value => value * 257);
      const image: RgbaImage = { width: 2, height: 1, data, ...(depth === 16 ? { data16 } : {}),
        space: "b-w", channels: 2, hasAlpha: true, icc };
      const signal = new AbortController().signal;
      const fs = createMemoryFuseFileSystem();
      onTestFinished(() => fs.destroy());
      const storage = new PagedStorage({ fs, cwd: "/", env: {}, signal }, 1);
      onTestFinished(() => storage.close());
      const position = storage.allocate(data.length);
      await storage.write(position, data);
      const position16 = storage.allocate(data16.byteLength);
      await storage.write(position16, new Uint8Array(data16.buffer));
      const warnings: string[] = [];
      const options = { pngColorType: color, pngBitDepth: color === 3 ? 8 as const : depth,
        onPngWarning: (message: string) => { warnings.push(message); } };
      const encode = async (removed = false, excluded = false) => {
        const input = { ...image, icc: removed ? undefined : icc };
        const settings = { ...options, pngExcludeChunks: excluded ? ["iccp"] : [] };
        if (!stored) return encodePngImage(input, settings);
        const chunks: Uint8Array[] = [];
        for await (const chunk of encodePngFromStorage({ ...input, position,
          ...(depth === 16 ? { storedData16: { position: position16, length: data16.length } } : {}) }, storage, signal, settings)) chunks.push(chunk);
        return new Uint8Array(Buffer.concat(chunks));
      };
      const output = await encode();
      const actualColor = color ?? 4;
      expect(output[25]).toBe(actualColor);
      const gray = actualColor === 0 || actualColor === 4;
      const compatible = gray === (profile === "gray.icc");
      expect(warnings).toEqual(compatible ? [] : [profile === "gray.icc"
        ? "profile 'icc': 'GRAY': Gray color space not permitted on RGB PNG"
        : "profile 'icc': 'RGB ': RGB color space not permitted on grayscale PNG"]);
      let embedded: Uint8Array | undefined;
      const view = new DataView(output.buffer, output.byteOffset, output.byteLength);
      for (let offset = 8; offset < output.length; offset += view.getUint32(offset) + 12) {
        if (String.fromCharCode(...output.subarray(offset + 4, offset + 8)) !== "iCCP") continue;
        const payload = output.subarray(offset + 8, offset + 8 + view.getUint32(offset));
        embedded = new Uint8Array(inflateSync(payload.subarray(payload.indexOf(0) + 2)));
      }
      expect(embedded).toEqual(compatible ? icc : undefined);
      const decoded = decodePngImage(output);
      warnings.length = 0;
      for (const control of [await encode(true), await encode(false, true)]) {
        const plain = decodePngImage(control);
        expect(plain.icc).toBeUndefined();
        expect(plain.data).toEqual(decoded.data);
        expect(plain.data16).toEqual(decoded.data16);
      }
      expect(warnings).toEqual([]);
      expect(image.icc).toEqual(new Uint8Array(Buffer.from(profiles[profile], "base64")));
    });
  }
}
