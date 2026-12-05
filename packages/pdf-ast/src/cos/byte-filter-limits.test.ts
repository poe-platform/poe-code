import {expect, it} from "vitest";
import {decodePdfFilter} from "./filters.js";

it.each([
  ["ASCIIHexDecode", new TextEncoder().encode("41".repeat(128)), 128],
  ["AHx", new TextEncoder().encode("41".repeat(128)), 128],
  ["ASCII85Decode", new TextEncoder().encode("z".repeat(128)), 512],
  ["A85", new TextEncoder().encode("z".repeat(128)), 512],
  ["RunLengthDecode", new Uint8Array([129, 65, 129, 66, 128]), 256],
  ["RL", new Uint8Array([129, 65, 129, 66, 128]), 256],
] as const)("enforces decoded-byte budgets for %s", (name, input, size) => {
  expect(decodePdfFilter(name, input, undefined, size)).toHaveLength(size);
  for (const limit of [0, 10, size - 1]) {
    expect(() => decodePdfFilter(name, input, undefined, limit)).toThrow(expect.objectContaining({code: "E_LIMIT"}));
  }
});

it.each([
  ["ASCIIHexDecode", "A>", [160]],
  ["ASCII85Decode", "!!~>", [0]],
] as const)("finalizes %s before ignored input beyond the Wasm transfer window", (name, prefix, expected) => {
  const bytes = new Uint8Array(131072).fill(255);
  bytes.set(new TextEncoder().encode(prefix));
  expect(decodePdfFilter(name, bytes)).toEqual(Uint8Array.from(expected));
});
