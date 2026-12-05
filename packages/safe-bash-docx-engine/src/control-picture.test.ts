import {deflateSync} from "node:zlib";
import {expect, it, vi} from "vitest";
import {adler32} from "safe-bash-checksum-engine/adler32";
import {joinBytes, pngChunk} from "../tests/fixtures/raster.js";
import {admitControlPng} from "./control-picture.js";

vi.mock("safe-bash-checksum-engine/adler32", async importOriginal => {
  const actual = await importOriginal<typeof import("safe-bash-checksum-engine/adler32")>();
  return {...actual, adler32: vi.fn(actual.adler32)};
});

it.each(["picture-control", "retained-image"] as const)("verifies %s pixel checksums through Rust without changing PNG bytes", async profile => {
  const width = 257, height = 65, stride = width * 4 + 1;
  const raw = Uint8Array.from({length: stride * height}, (_, i) => i % stride === 0 ? 0 : i * 37 + 11);
  const header = new Uint8Array(13), view = new DataView(header.buffer);
  view.setUint32(0, width); view.setUint32(4, height); header.set([8, 6], 8);
  const compressed = deflateSync(raw), signature = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
  const png = joinBytes(signature, pngChunk("IHDR", header), pngChunk("IDAT", compressed), pngChunk("IEND", new Uint8Array()));
  const original = png.slice(), context = {signal: new AbortController().signal};
  vi.mocked(adler32).mockClear();
  const admitted = await admitControlPng(png, context, profile);
  expect(admitted).toEqual(original);
  expect(admitted).not.toBe(png);
  expect(png).toEqual(original);
  expect(adler32).toHaveBeenCalled();
  // Recompute the PNG chunk CRC so the corrupted zlib checksum is tested independently.
  compressed[compressed.length - 1] = compressed[compressed.length - 1]! ^ 1;
  const damaged = joinBytes(signature, pngChunk("IHDR", header), pngChunk("IDAT", compressed), pngChunk("IEND", new Uint8Array()));
  await expect(admitControlPng(damaged, context, profile)).rejects.toThrow("PNG pixel length or checksum mismatch");
});
