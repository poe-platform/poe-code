import { expect, it, vi } from "vitest";
import { createByteCodec } from "@poe-code/compression";
import { encodeGraphImage, type ImageSurface } from "./codecs.js";
import type { CapabilityContext } from "../../contracts.js";

vi.mock("@poe-code/compression", async importOriginal => {
  const actual = await importOriginal<typeof import("@poe-code/compression")>();
  return { ...actual, createByteCodec: vi.fn((options) => {
    const codec = actual.createByteCodec(options);
    return { ...codec, close: vi.fn(() => codec.close()) };
  }) };
});

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 100000, outputBytes: 100000, workbookWork: 65536, cells: 100, sheets: 10, operations: 100 }
};
const solid: ImageSurface = { width: 128, height: 128, commands: [], raster: {
  width: 128, height: 128,
  rgba: Uint8Array.from({ length: 128 * 128 * 4 }, (_, i) => [18, 52, 86, 255][i % 4]!)
} };

it.each(["solid", "noise"])("charges actual PNG bytes for %s pixels", async style => {
  let seed = 123456789;
  const surface = style === "solid" ? solid : { ...solid, raster: { ...solid.raster!,
    rgba: Uint8Array.from(solid.raster!.rgba, () => {
      seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;
      return seed & 255;
    })
  } };
  const expected = await encodeGraphImage(surface, "png", context);
  if (style === "solid") expect(expected.length).toBe(361);
  else expect(expected.length).toBeGreaterThan(65536);
  for (const outputBytes of [expected.length, expected.length * 2]) {
    expect(await encodeGraphImage(surface, "png", {
      ...context, limits: { ...context.limits, outputBytes }
    })).toEqual(expected);
  }
  await expect(encodeGraphImage(surface, "png", {
    ...context, limits: { ...context.limits, outputBytes: expected.length - 1 }
  })).rejects.toMatchObject({ code: "resource-limit", message: "ssconvert image output bytes limit exceeded" });
  expect(vi.mocked(createByteCodec).mock.results.at(-1)!.value.close).toHaveBeenCalledOnce();
});

it("retains raster work admission and pre-abort before creating the PNG codec", async () => {
  vi.mocked(createByteCodec).mockClear();
  await expect(encodeGraphImage(solid, "png", {
    ...context, limits: { ...context.limits, workbookWork: 65535 }
  })).rejects.toThrow("raster work limit exceeded");
  const reason = new Error("stopped");
  await expect(encodeGraphImage(solid, "png", { ...context, signal: AbortSignal.abort(reason) })).rejects.toBe(reason);
  expect(createByteCodec).not.toHaveBeenCalled();
});

it("stops consuming compressed chunks as soon as PNG framing and data exceed the limit", async () => {
  const close = vi.fn();
  const resumed = vi.fn();
  vi.mocked(createByteCodec).mockReturnValueOnce({ complete: false, consumed: 0, close,
    *push() { yield new Uint8Array(44); resumed(); throw new Error("consumed past limit"); }
  });
  await expect(encodeGraphImage(solid, "png", {
    ...context, limits: { ...context.limits, outputBytes: 100 }
  })).rejects.toThrow("output bytes limit exceeded");
  expect(resumed).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalledOnce();
});
