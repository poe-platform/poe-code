import {readFileSync} from "node:fs";
import {expect, it, vi} from "vitest";
import {crc32Be} from "safe-bash-checksum-engine/crc32-be";
import {oggCrc} from "./ogg.js";

vi.mock("safe-bash-checksum-engine/crc32-be", async importOriginal => {
  const actual = await importOriginal<typeof import("safe-bash-checksum-engine/crc32-be")>();
  return {...actual, crc32Be: vi.fn(actual.crc32Be)};
});

it("masks the Ogg checksum field across every split without changing borrowed bytes", () => {
  // Independent empty-page vector, including its stored little-endian CRC.
  const page = Uint8Array.from([79,103,103,83,0,6,0,0,0,0,0,0,0,0,1,0,0,0,0,0,0,0,86,120,136,86,0]);
  const original = page.slice();
  vi.mocked(crc32Be).mockClear();
  expect(oggCrc(page)).toBe(0x56887856);
  expect(crc32Be).toHaveBeenCalled();
  for (let split = 0; split <= page.length; split++) {
    expect(oggCrc(page.subarray(split), oggCrc(page.subarray(0, split)), split)).toBe(0x56887856);
  }
  let value = 0;
  for (let offset = 0; offset < page.length; offset++) value = oggCrc(page.subarray(offset, offset + 1), value, offset);
  expect(value).toBe(0x56887856);
  expect(page).toEqual(original);
});

it("preserves seeded payload checksums and offset views beyond the WASM transfer window", () => {
  const vectors = readFileSync(new URL("../../safe-bash-checksum-engine/tests/fixtures/crc32-be.txt", import.meta.url), "utf8")
    .trim().split("\n").filter(line => !line.startsWith("#"));
  for (const line of vectors) {
    const [length, seed, expected] = line.split(" ").map(Number) as [number, number, number];
    const backing = Uint8Array.from({length: length + 19}, (_, i) => (i - 7) * 197 + 11);
    const bytes = backing.subarray(7, 7 + length), original = backing.slice();
    expect(oggCrc(bytes, seed, 27)).toBe(expected);
    let value = seed;
    for (let offset = 0; offset < bytes.length; offset += 997) value = oggCrc(bytes.subarray(offset, offset + 997), value, 27 + offset);
    expect(value).toBe(expected);
    expect(backing).toEqual(original);
  }
});
