import { expect, it } from "vitest";
import { readImageMetadata } from "@poe-code/image-ast/portable";
import { textProperty, writeProperties, writePropertiesStream } from "./properties.js";
import { runSipsCli } from "./index.js";
import fixture from "./tiff-directory-fixture.json" with { type: "json" };

const metadata = readImageMetadata(Uint8Array.from(Buffer.from(fixture, "hex")));

function directory(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), little = bytes[0] === 73;
  const position = view.getUint32(4, little), count = view.getUint16(position, little);
  const entries = new Map<number, Uint8Array>();
  for (let index = 0; index < count; index++) {
    const at = position + 2 + index * 12;
    entries.set(view.getUint16(at, little), bytes.slice(at, at + 12));
  }
  return { position, entries, little, next: view.getUint32(position + 2 + count * 12, little) };
}

it("reuses TIFF directory storage for sixteen equal-size artist replacements", async () => {
  const original = Uint8Array.from(Buffer.from(fixture, "hex")), before = directory(original);
  const files = new Map([["/sample.tiff", original]]);
  let allocated = 0, position = 0;
  for (let index = 0; index < 16; index++) {
    const artist = `Studio${String(index).padStart(3, "0")}`;
    expect(await runSipsCli(["-s", "artist", artist, "/sample.tiff"], files)).toMatchObject({ exitCode: 0, stderr: "" });
    const bytes = files.get("/sample.tiff")!, active = directory(bytes);
    const entry = active.entries.get(315)!, value = new DataView(entry.buffer);
    const start = value.getUint32(8, active.little), length = value.getUint32(4, active.little);
    expect(new TextDecoder().decode(bytes.subarray(start, start + length))).toBe(artist + "\0");
    expect(active.little).toBe(before.little);
    expect(active.next).toBe(before.next);
    for (const [tag, entry] of before.entries) expect(active.entries.get(tag)).toEqual(entry);
    expect(bytes.subarray(8, original.length)).toEqual(original.subarray(8));
    if (!index) { allocated = bytes.length; position = active.position; }
    expect(bytes.length).toBe(allocated);
    expect(active.position).toBe(position);
    if (index) expect(new TextDecoder().decode(bytes)).not.toContain(`Studio${String(index - 1).padStart(3, "0")}`);
  }
});

function simpleTiff(little: boolean): Uint8Array {
  const bytes = new Uint8Array(96), data = new DataView(bytes.buffer);
  bytes.set(little ? [73, 73, 42, 0] : [77, 77, 0, 42]); data.setUint32(4, 32, little);
  bytes.fill(123, 8, 32); data.setUint16(32, 4, little);
  for (const [index, [tag, type, count, value]] of [[273, 4, 1, 8], [279, 4, 1, 24], [305, 2, 4, 0], [315, 2, 10, 86]].entries()) {
    const at = 34 + index * 12;
    data.setUint16(at, tag!, little); data.setUint16(at + 2, type!, little);
    data.setUint32(at + 4, count!, little); data.setUint32(at + 8, value!, little);
  }
  bytes.set(new TextEncoder().encode("app\0"), 66);
  bytes.set(new TextEncoder().encode("Studio000\0"), 86);
  return bytes;
}

it.each([true, false])("reclaims growing, shrinking, inline and deleted TIFF values (little=%s)", little => {
  const original = simpleTiff(little);
  let bytes = original;
  for (const artist of ["Studio001", "Longer artist", "Odd size", "X", null, "Studio002"]) {
    bytes = writeProperties(bytes, "tiff", new Map([["artist", artist]]), metadata);
    const active = directory(bytes);
    expect(active.position).toBe(32);
    expect(active.little).toBe(little);
    expect(bytes.subarray(8, 32)).toEqual(original.subarray(8, 32));
    for (const tag of [273, 279, 305]) expect(active.entries.get(tag)).toEqual(directory(original).entries.get(tag));
    expect(textProperty({ ...metadata, exif: bytes }, "artist")).toBe(artist ?? undefined);
    const length = artist === null ? 42 : 54 + (artist.length < 4 ? 0 : artist.length + 1 + (artist.length + 1) % 2);
    expect(bytes.length).toBe(32 + length);
    expect(new TextDecoder().decode(bytes)).not.toContain("Studio000");
  }
});

it.each(["shared value", "strip pixels", "tile pixels", "JPEG thumbnail", "linked directory", "EXIF directory", "unknown type", "unclaimed suffix"])("preserves TIFF storage containing %s", kind => {
  const original = simpleTiff(false), data = new DataView(original.buffer);
  if (kind === "shared value") { data.setUint32(62, 10); data.setUint32(66, 86); }
  if (["strip pixels", "tile pixels", "JPEG thumbnail"].includes(kind)) {
    data.setUint32(42, 86); data.setUint32(54, 10);
    if (kind !== "strip pixels") { data.setUint16(34, kind === "tile pixels" ? 324 : 513); data.setUint16(46, kind === "tile pixels" ? 325 : 514); }
  }
  if (kind === "linked directory") data.setUint32(82, 8);
  if (kind === "EXIF directory") { data.setUint16(58, 34665); data.setUint16(60, 4); data.setUint32(62, 1); data.setUint32(66, 8); }
  if (kind === "unknown type") data.setUint16(60, 13);
  const input = kind === "unclaimed suffix" ? Uint8Array.from([...original, 99]) : original;
  const output = writeProperties(input, "tiff", new Map([["artist", "Studio001"]]), metadata);
  expect(output.subarray(8, input.length)).toEqual(input.subarray(8));
  expect(directory(output).position).toBe(input.length + input.length % 2);
  expect(textProperty({ ...metadata, exif: output }, "artist")).toBe("Studio001");
});

it("streams repeated TIFF edits without retaining history", async () => {
  let bytes = Uint8Array.from(Buffer.from(fixture, "hex"));
  for (const artist of ["Studio000", "Studio001", "Studio002"]) {
    const input = bytes, chunks: Uint8Array[] = [];
    for await (const chunk of writePropertiesStream({ size: input.length, async read(start, length) {
      expect(length).toBeLessThanOrEqual(16384);
      return input.slice(start, start + length);
    } }, "tiff", new Map([["artist", artist]]), metadata, new AbortController().signal)) chunks.push(chunk);
    bytes = Uint8Array.from(Buffer.concat(chunks));
    expect(bytes.length).toBe(788);
    expect(directory(bytes).position).toBe(556);
    expect(textProperty({ ...metadata, exif: bytes }, "artist")).toBe(artist);
  }
});

it("reuses a TIFF directory at the metadata byte limit", () => {
  const first = writeProperties(simpleTiff(true), "tiff", new Map([["artist", "a".repeat(65445)]]), metadata);
  const second = writeProperties(first, "tiff", new Map([["artist", "b".repeat(65445)]]), metadata);
  expect(second.length).toBe(first.length);
  expect(directory(second).position).toBe(32);
  expect(textProperty({ ...metadata, exif: second }, "artist")).toBe("b".repeat(65445));
  expect(() => writeProperties(second, "tiff", new Map([["artist", "c".repeat(65446)]]), metadata)).toThrow("metadata byte limit");
});

it("retains other editable values when rebuilding the TIFF tail", () => {
  let bytes = writeProperties(simpleTiff(false), "tiff", new Map([["description", "Retained description"], ["dpiWidth", "144"]]), metadata);
  const size = bytes.length;
  for (const artist of ["Studio001", "Studio002"]) {
    bytes = writeProperties(bytes, "tiff", new Map([["artist", artist]]), metadata);
    expect(bytes.length).toBe(size);
    expect(directory(bytes).position).toBe(32);
    expect(textProperty({ ...metadata, exif: bytes }, "description")).toBe("Retained description");
    const entry = directory(bytes).entries.get(282)!, offset = new DataView(entry.buffer).getUint32(8);
    const ratio = new DataView(bytes.buffer, bytes.byteOffset + offset, 8);
    expect(ratio.getUint32(0) / ratio.getUint32(4)).toBe(144);
  }
});
