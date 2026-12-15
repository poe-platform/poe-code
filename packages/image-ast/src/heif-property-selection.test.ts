import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { readHeifMetadata } from "./codecs/heif.js";
import { readHeifMetadataFromSource } from "./codecs/heif-storage.js";

function box(type: string, ...parts: Uint8Array[]): Buffer {
  const payload = Buffer.concat(parts), header = Buffer.alloc(8);
  header.writeUInt32BE(8 + payload.length);
  header.write(type, 4);
  return Buffer.concat([header, payload]);
}

function fixture(properties: Uint8Array[], indices: number[] | undefined, primary = 1): Buffer {
  const associations: Buffer[] = [];
  if (indices !== undefined) {
    for (const [id, selected] of [[1, indices], [2, [1, 2]]] as const) {
      const entry = Buffer.alloc(3 + selected.length * 2);
      entry.writeUInt16BE(id);
      entry[2] = selected.length;
      selected.forEach((index, i) => entry.writeUInt16BE(index, 3 + i * 2));
      associations.push(entry);
    }
  }
  return Buffer.concat([
    box("ftyp", Buffer.from("avif\0\0\0\0avif")),
    box("meta", Buffer.alloc(4), box("pitm", Buffer.from([0, 0, 0, 0, 0, primary])),
      box("iprp", box("ipco", ...properties),
        ...(indices === undefined ? [] : [box("ipma", Buffer.from([0, 0, 0, 1, 0, 0, 0, 2]), ...associations)])))
  ]);
}

async function inspect(bytes: Buffer) {
  const reads: { position: number; length: number }[] = [];
  const metadata = await readHeifMetadataFromSource({
    size: bytes.length,
    async read(position, length) {
      expect(length).toBeLessThanOrEqual(4096);
      reads.push({ position, length });
      return bytes.subarray(position, position + length);
    }
  }, new AbortController().signal);
  expect(metadata).toEqual(readHeifMetadata(new Uint8Array(bytes)));
  return { metadata, reads };
}

it.each([10, 50, 90, 255])("bounds source reads for %i associated extension properties", async count => {
  const properties = Array.from({ length: count }, () => box("zzzz", Buffer.alloc(512)));
  const bytes = fixture(properties, properties.map((_, i) => i + 1));
  const { reads } = await inspect(bytes);
  // Header discovery plus two property walks, independent of association count.
  expect(reads.reduce((sum, read) => sum + read.length, 0)).toBeLessThan(bytes.length * 3 + 32768);
});

it.each([
  { indices: [2, 1], primary: 1, orientation: 5 },
  { indices: [1, 2], primary: 1, orientation: 7 },
  { indices: [1, 1], primary: 1, orientation: 3 },
  { indices: [0, 300, 0x8002, 0x8001, 300], primary: 1, orientation: 5 },
  { indices: [], primary: 1, orientation: undefined },
  { indices: [0], primary: 1, orientation: undefined },
  { indices: [2, 1], primary: 2, orientation: 7 },
  { indices: [2, 1], primary: 3, orientation: 7 },
  { indices: undefined, primary: 1, orientation: 7 }
])("preserves associations $indices for primary $primary", async ({ indices, primary, orientation }) => {
  const { metadata } = await inspect(fixture([
    box("irot", Uint8Array.of(3)), box("imir", Uint8Array.of(0))
  ], indices, primary));
  expect(metadata.orientation).toBe(orientation);
});

it.each([[], [0], [1], [1, 1]].map(indices => ({ indices })))("does not scan the property tail for selection $indices", async ({ indices }) => {
  const properties = [box("irot", Uint8Array.of(3)), ...Array.from({ length: 90 }, () => box("zzzz", Buffer.alloc(512)))];
  const { reads } = await inspect(fixture(properties, indices));
  // The fallback metadata walk must visit this middle page exactly once.
  expect(reads.filter(read => read.position === 4096 && read.length === 4096)).toHaveLength(1);
});

it("reads a selected property header across a source-page boundary", async () => {
  const bytes = fixture([box("zzzz", Buffer.alloc(4024)), box("irot", Uint8Array.of(3))], [2, 2]);
  expect(bytes.indexOf("irot") - 4).toBe(4094);
  expect((await inspect(bytes)).metadata.orientation).toBe(3);
});

it.each([1, 7, 100000])("preserves valid selections before malformed property size %i", async size => {
  const invalid = box("zzzz");
  invalid.writeUInt32BE(size);
  const bytes = fixture([box("irot", Uint8Array.of(3)), invalid, box("imir", Uint8Array.of(0))], [3, 1, 1]);
  expect((await inspect(bytes)).metadata.orientation).toBe(3);
});

it("ignores a truncated property header", async () => {
  const bytes = fixture([box("irot", Uint8Array.of(3)), Buffer.alloc(7)], [2, 1]);
  expect((await inspect(bytes)).metadata.orientation).toBe(6);
});

it.each(["avif/icc_profile.avif", "avif/cicp-car-small.avif", "avif/rot1mir1.avif", "avif/mini.avif",
  "heif/depth8.heic", "heif/clean-aperture.heic"])("preserves complete metadata for %s", async name => {
  await inspect(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));
});

it.each(["cancel", "short", "error"])("propagates %s during the selected-property walk", async mode => {
  const bytes = fixture(Array.from({ length: 90 }, () => box("zzzz", Buffer.alloc(512))), [90, 1]);
  const controller = new AbortController(), reason = new Error("source stopped");
  let visits = 0;
  await expect(readHeifMetadataFromSource({
    size: bytes.length,
    async read(position, length, options) {
      expect(options?.signal).toBe(controller.signal);
      if (position === 4096 && ++visits === 2) {
        if (mode === "cancel") controller.abort(reason);
        else if (mode === "short") return new Uint8Array(length - 1);
        else throw reason;
      }
      return bytes.subarray(position, position + length);
    }
  }, controller.signal)).rejects.toThrow(mode === "short" ? "Truncated HEIF source" : reason);
  expect(visits).toBe(2);
});

it("keeps selected box locations valid when the source reuses its read buffer", async () => {
  const bytes = fixture([box("irot", Uint8Array.of(3)), box("zzzz", Buffer.alloc(9000)),
    box("imir", Uint8Array.of(0))], [3, 1, 3]);
  const loan = Buffer.alloc(4096);
  expect(await readHeifMetadataFromSource({
    size: bytes.length,
    async read(position, length) {
      loan.fill(0);
      loan.set(bytes.subarray(position, position + length));
      return loan.subarray(0, length);
    }
  }, new AbortController().signal)).toEqual(readHeifMetadata(new Uint8Array(bytes)));
});
