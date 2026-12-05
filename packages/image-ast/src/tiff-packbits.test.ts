import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { createTiffCompressor } from "./codecs/tiff-compression.js";

it("keeps narrow rows in bounded output chunks instead of one write per row", () => {
  const codec = createTiffCompressor({tiffCompression: "packbits"}, 1, 1);
  try {
    const parts = [...codec.push(new Uint8Array(4096))];
    expect(parts).toHaveLength(1);
    expect(parts[0]).toEqual(new Uint8Array(8192));
  } finally { codec.close(); }
});

// Captured from the original TypeScript encoder before sharing Rust PackBits.
it.each([
  [150000, 150000, 75049, "f802d01ed74664d6aee568bf9a4b387670e3e130770afbd4ff2e52d985ac7122"],
  [137, 150000, 76649, "13bbc3be16dc455e1895dcbb483d1aee5f85e85894fffc0d3771aefa81d797ed"],
  [150000, 65536, 75052, "75dce3b9ce96f19d88d7d1b327ca0d66f346c138d9e6a0cf594e0a6773cf0f0a"],
  [137, 129, 77587, "c54b3ff84029f61e9ea1471e25505ac4c7b5350a7f4597d9abde7b26ba8718bf"]
] as const)("preserves PackBits bytes for row width %i and input chunks %i", (row, chunk, length, digest) => {
  const input = Uint8Array.from({length: 150000}, (_, i) => i % 499 < 255 ? 19 : i % 256);
  const codec = createTiffCompressor({tiffCompression: "packbits"}, row, 1), parts: Uint8Array[] = [];
  try {
    for (let at = 0; at < input.length; at += chunk) parts.push(...codec.push(input.subarray(at, at + chunk)));
    parts.push(...codec.push(new Uint8Array(), true));
    const output = Buffer.concat(parts);
    expect(output.length).toBe(length);
    expect(createHash("sha256").update(output).digest("hex")).toBe(digest);
  } finally { codec.close(); }
});
