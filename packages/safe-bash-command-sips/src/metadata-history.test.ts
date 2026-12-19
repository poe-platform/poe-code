import { expect, it } from "vitest";
import sharp, { decodeImage, encodeImage } from "@poe-code/image-ast";
import { crc32 } from "safe-bash-checksum-engine/crc32";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { runSipsCli } from "./index.js";

// Walk the serialized containers independently of the command and image reader.
function records(bytes: Uint8Array, format: "png" | "jpeg"): { type: string; bytes: Uint8Array }[] {
  const records = [], view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let position = format === "png" ? 8 : 2;
  while (position + 4 <= bytes.length) {
    if (format === "png") {
      const length = view.getUint32(position), type = new TextDecoder().decode(bytes.subarray(position + 4, position + 8));
      records.push({ type, bytes: bytes.subarray(position + 8, position + 8 + length) });
      position += length + 12;
    } else {
      if (bytes[position + 1] === 218 || bytes[position + 1] === 217) break;
      const length = view.getUint16(position + 2);
      records.push({ type: String(bytes[position + 1]), bytes: bytes.subarray(position + 4, position + length + 2) });
      position += length + 2;
    }
  }
  return records;
}

it.each(["png", "jpeg"] as const)("replaces %s serialized metadata without retaining previous values", async format => {
  const original = await sharp({ create: { width: 2, height: 2, channels: 3, background: "red" } }).toFormat(format).toBuffer();
  const files = new Map([["in", original]]);
  expect((await runSipsCli(["-s", "copyright", "sample author", "in"], files)).exitCode).toBe(0);
  const sizes: number[] = [];
  for (const value of ["first", "other", "final"]) {
    expect((await runSipsCli(["-s", "description", value, "in"], files)).exitCode).toBe(0);
    const bytes = files.get("in")!;
    sizes.push(bytes.length);
    const metadata = records(bytes, format).filter(record => format === "png" ? record.type === "eXIf" : record.type === "225" && new TextDecoder().decode(record.bytes.subarray(0, 6)) === "Exif\0\0");
    expect(metadata).toHaveLength(1);
    const serialized = new TextDecoder().decode(metadata[0]!.bytes);
    expect(serialized).toContain(value);
    for (const stale of ["first", "other", "final"].filter(previous => previous !== value)) expect(serialized).not.toContain(stale);
    const copy = new Map([["copy", bytes.slice()]]);
    expect((await runSipsCli(["-g", "description", "-g", "copyright", "copy"], copy)).stdout).toBe(`copy\n  description: ${value}\n  copyright: sample author\n`);
  }
  expect(new Set(sizes).size).toBe(1);
  expect((await runSipsCli(["-d", "description", "in"], files)).exitCode).toBe(0);
  const bytes = files.get("in")!;
  for (const stale of ["first", "other", "final"]) expect(new TextDecoder().decode(bytes)).not.toContain(stale);
  expect((await runSipsCli(["-g", "description", "-g", "copyright", "in"], files)).stdout).toBe("in\n  description: <nil>\n  copyright: sample author\n");
  expect(await sharp(bytes).raw().toBuffer()).toEqual(await sharp(original).raw().toBuffer());
});

it.each(["png", "jpeg"] as const)("removes legacy private %s records while keeping unrelated metadata", async format => {
  const original = await sharp({ create: { width: 2, height: 2, channels: 3, background: "red" } }).toFormat(format).toBuffer();
  const payloads = format === "png"
    ? ["safe-bash-sips\0\0\0\0\0[[\"description\",\"first\"]]", "safe-bash-sips\0\0\0\0\0[[\"description\",\"other\"]]", "Software\0\0\0\0\0Unrelated editor"]
    : ["safe-bash-sips\0[[\"description\",\"first\"]]", "safe-bash-sips\0[[\"description\",\"other\"]]", "Unrelated comment"];
  const chunks = payloads.map(payload => {
    const content = new TextEncoder().encode(payload), bytes = new Uint8Array(content.length + (format === "png" ? 12 : 4)), view = new DataView(bytes.buffer);
    if (format === "png") {
      view.setUint32(0, content.length); bytes.set(new TextEncoder().encode("iTXt"), 4); bytes.set(content, 8);
      view.setUint32(bytes.length - 4, crc32(bytes.subarray(4, bytes.length - 4)));
    } else { bytes.set([255, 254]); view.setUint16(2, content.length + 2); bytes.set(content, 4); }
    return bytes;
  });
  const position = format === "png" ? 33 : 2;
  const tagged = new Uint8Array(original.length + chunks.reduce((size, chunk) => size + chunk.length, 0));
  tagged.set(original.subarray(0, position));
  let offset = position;
  for (const chunk of chunks) { tagged.set(chunk, offset); offset += chunk.length; }
  tagged.set(original.subarray(position), offset);
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/in", tagged);
  for (const args of [["-s", "copyright", "Owner"], ["-d", "copyright"]]) {
    expect((await runSipsCli([...args, "/in"], { filesystem: fs, cwd: "/" })).exitCode).toBe(0);
    const output = await readFuseFile(fs, "/in");
    const metadata = records(output, format).filter(record => record.type === (format === "png" ? "iTXt" : "254"));
    expect(metadata.map(record => new TextDecoder().decode(record.bytes))).toEqual([payloads[2]]);
    expect(await sharp(output).raw().toBuffer()).toEqual(await sharp(original).raw().toBuffer());
  }
});

it.each([true, false])("preserves shared EXIF values, child directories and thumbnail bytes (little=%s)", async little => {
  const exif = new Uint8Array(118), view = new DataView(exif.buffer);
  exif.set(little ? [73, 73, 42, 0] : [77, 77, 0, 42]); view.setUint32(4, 8, little);
  view.setUint16(8, 3, little);
  const entry = (offset: number, tag: number, type: number, count: number, value: number) => {
    view.setUint16(offset, tag, little); view.setUint16(offset + 2, type, little); view.setUint32(offset + 4, count, little); view.setUint32(offset + 8, value, little);
  };
  entry(10, 270, 2, 6, 112); // Description shares its old value with child metadata.
  entry(22, 34665, 4, 1, 50);
  entry(34, 305, 2, 6, 106); // Software is not edited by sips.
  view.setUint32(46, 68, little); // Thumbnail IFD.
  view.setUint16(50, 1, little); entry(52, 37510, 7, 6, 112);
  view.setUint16(68, 2, little); entry(70, 513, 4, 1, 98); entry(82, 514, 4, 1, 8);
  exif.set([255, 216, 1, 2, 3, 4, 255, 217], 98);
  exif.set(new TextEncoder().encode("Editor"), 106);
  exif.set(new TextEncoder().encode("shared"), 112);
  const original = await sharp({ create: { width: 2, height: 2, channels: 3, background: "red" } }).png().toBuffer();
  const bytes = encodeImage({ ...decodeImage(original), exif }, { format: "png" }).data;
  const files = new Map([["in", bytes]]), sizes: number[] = [];
  for (const value of ["first", "other", "final"]) {
    expect((await runSipsCli(["-s", "description", value, "in"], files)).exitCode).toBe(0);
    const profile = records(files.get("in")!, "png").find(record => record.type === "eXIf")!.bytes;
    expect(profile.subarray(50, 118)).toEqual(exif.subarray(50));
    sizes.push(profile.length);
    expect((await runSipsCli(["-g", "description", "-g", "software", "in"], files)).stdout).toBe(`in\n  description: ${value}\n  software: Editor\n`);
  }
  expect(new Set(sizes).size).toBe(1);
});
