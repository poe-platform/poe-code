import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { replacePresentationText } from "./text-replacement.js";
import { resourceContext } from "./resource-limits.js";
import { openBinaryPresentation } from "./binary-ppt-compound.js";

const original = new Uint8Array(gunzipSync(readFileSync(new URL("./fixtures/binary-title.ppt.gz", import.meta.url))));
const context = resourceContext({ limits: { maxBytes: 2_000_000 }, xmlLimits: { maxBytes: 100_000, maxNodes: 10000, maxDepth: 32 } });
const options = { find: "Overview", with: "Overview revised", first: true as const, select: { kind: "slide" as const, position: { coordinateSystem: "one-based" as const, value: 1 } } };

// Independent read-only CFB oracle for the v3 fixture, including mini streams.
function streams(bytes: Uint8Array) {
  const data = Buffer.from(bytes), sector = 1 << data.readUInt16LE(30);
  const fat: number[] = [];
  for (let i = 0; i < data.readUInt32LE(44); i++) {
    const start = (data.readUInt32LE(76 + i * 4) + 1) * sector;
    for (let at = start; at < start + sector; at += 4) fat.push(data.readUInt32LE(at));
  }
  function chain(start: number, table: number[], source: Buffer, size: number, header = 0): Buffer {
    const parts: Buffer[] = [], seen = new Set<number>();
    while (start !== 0xfffffffe) {
      expect(seen.has(start)).toBe(false); seen.add(start);
      expect(start).toBeLessThan(table.length);
      parts.push(source.subarray((start + header) * size, (start + header + 1) * size));
      start = table[start]!;
    }
    return Buffer.concat(parts);
  }
  const directory = chain(data.readUInt32LE(48), fat, data, sector, 1);
  const mini = chain(directory.readUInt32LE(116), fat, data, sector, 1);
  const miniFatBytes = chain(data.readUInt32LE(60), fat, data, sector, 1);
  const miniFat = Array.from({ length: miniFatBytes.length / 4 }, (_, i) => miniFatBytes.readUInt32LE(i * 4));
  const result = new Map<string, Buffer>();
  for (let at = 128; at < directory.length; at += 128) {
    if (directory[at + 66] !== 2) continue;
    const name = directory.subarray(at, at + directory.readUInt16LE(at + 64) - 2).toString("utf16le");
    const size = directory.readUInt32LE(at + 120), start = directory.readUInt32LE(at + 116);
    result.set(name, size ? (size < 4096 ? chain(start, miniFat, mini, 64) : chain(start, fat, data, sector, 1)).subarray(0, size) : Buffer.alloc(0));
  }
  return result;
}
function records(data: Buffer) {
  const result = new Map<number, { type: number; end: number; parent: number | undefined }>();
  function walk(start: number, end: number, parent?: number) {
    while (start < end) {
      expect(start + 8).toBeLessThanOrEqual(end);
      const next = start + 8 + data.readUInt32LE(start + 4);
      expect(next).toBeLessThanOrEqual(end);
      result.set(start, { type: data.readUInt16LE(start + 2), end: next, parent });
      if ((data.readUInt16LE(start) & 15) === 15) walk(start + 8, next, start);
      start = next;
    }
    expect(start).toBe(end);
  }
  walk(0, data.length);
  return result;
}
function pointers(container: Map<string, Buffer>) {
  const data = container.get("PowerPoint Document")!, boundaries = records(data);
  const objects = new Map<number, number>(), edits: number[] = [];
  let edit = container.get("Current User")!.readUInt32LE(16);
  while (edit) {
    expect(edits).not.toContain(edit); edits.push(edit);
    expect(boundaries.get(edit)?.type).toBe(4085);
    const directory = data.readUInt32LE(edit + 20), end = boundaries.get(directory)!.end;
    expect([6001, 6002]).toContain(boundaries.get(directory)?.type);
    for (let at = directory + 8; at < end;) {
      const header = data.readUInt32LE(at); at += 4;
      for (let id = header & 0xfffff, count = header >>> 20; count; count--, id++, at += 4) {
        const target = data.readUInt32LE(at);
        expect(boundaries.has(target)).toBe(true);
        expect(boundaries.get(target)!.parent).toBeUndefined();
        if (!objects.has(id)) objects.set(id, target);
      }
    }
    edit = data.readUInt32LE(edit + 16);
  }
  expect(boundaries.get(objects.get(data.readUInt32LE(edits[0]! + 24))!)?.type).toBe(1000);
  return { data, boundaries, objects, edits };
}

describe("binary PowerPoint text editing", () => {
  it("uses the original four-slide OLE regression", () => {
    expect(createHash("sha256").update(original).digest("hex")).toBe("ffe6b52010c53c83d430862c963246811aaf0dd20b905f8feeac3c46595cb239");
    expect(pointers(streams(original)).objects.size).toBe(21);
  });
  it.each(["Overview revised", "Short", "Revision", "Overview 😀", "Long ".repeat(100)])("relocates records and preserves objects for %j", async (title) => {
    const changed = await replacePresentationText(original, { ...options, with: title }, context);
    expect(changed.affected).toBe(1);
    expect(changed.bytes.subarray(0, 8)).toEqual(original.subarray(0, 8));
    const before = streams(original), after = streams(changed.bytes);
    const old = pointers(before), next = pointers(after), delta = (title.length - options.find.length) * 2;
    expect(next.data.length).toBe(old.data.length + delta);
    expect([...after.keys()]).toEqual([...before.keys()]);
    for (const [name, bytes] of before) if (!["PowerPoint Document", "Current User"].includes(name)) expect(after.get(name)!.equals(bytes)).toBe(true);
    for (const [id, at] of old.objects) {
      const target = next.objects.get(id)!;
      expect(next.boundaries.get(target)?.type).toBe(old.boundaries.get(at)?.type);
      if (id !== 14) expect(next.data.subarray(target, next.boundaries.get(target)!.end)).toEqual(old.data.subarray(at, old.boundaries.get(at)!.end));
      expect(target).toBe(at + (at > 50274 ? delta : 0));
    }
    const texts = [...next.boundaries].filter(([, r]) => r.type === 4000).map(([at, r]) => next.data.subarray(at + 8, r.end).toString("utf16le"));
    expect(texts).toContain(title);
    expect(texts).not.toContain("Overview");
    expect(texts).toContain("LOCK Overview 000073");
    expect(texts).toContain("NOTES Overview 000073");
    // Locate the title's sibling atoms by their records, independently of relocation.
    const titleRecord = [...next.boundaries].find(([at, record]) => record.type === 4000
      && next.data.subarray(at + 8, record.end).toString("utf16le") === title)![1];
    const siblings = [...next.boundaries].filter(([, record]) => record.parent === titleRecord.parent);
    const [styleAt, styleRecord] = siblings.find(([, record]) => record.type === 4001)!;
    const [specAt] = siblings.find(([, record]) => record.type === 4010)!;
    const style = next.data.subarray(styleAt + 8, styleRecord.end);
    // This fixture has a single paragraph and character run with these property masks.
    expect(style.readUInt32LE(6)).toBe(0x2a7801);
    expect(style.readUInt32LE(28)).toBe(0xf0000);
    expect(style.readUInt32LE(0)).toBe(title.length + 1);
    expect(style.readUInt32LE(24)).toBe(title.length + 1);
    expect(style.readUInt16LE(12)).toBe(0); // Original paragraph alignment.
    expect(style.readUInt16LE(34)).toBe(18); // Point size.
    expect(style.readUInt32LE(36)).toBe(0xfe000000); // Explicit black RGB.
    const fontId = style.readUInt16LE(32);
    const [fontAt] = [...next.boundaries].find(([at, record]) => record.type === 4023
      && next.data.readUInt16LE(at) >>> 4 === fontId)!;
    expect(next.data.subarray(fontAt + 8, fontAt + 72).toString("utf16le").split("\0")[0]).toBe("Calibri");
    expect(style.subarray(4, 24)).toEqual(old.data.subarray(50310, 50330));
    expect(style.subarray(28)).toEqual(old.data.subarray(50334, 50348));
    expect(next.data.readUInt32LE(specAt + 8)).toBe(title.length + 1);
  });
  it("supports repeated edits without stale relocation arithmetic", async () => {
    const first = await replacePresentationText(original, options, context);
    const second = await replacePresentationText(first.bytes, { ...options, find: options.with, with: "Overview" }, context);
    expect(streams(second.bytes)).toEqual(streams(original));
    pointers(streams(second.bytes));
  });
  it("relocates both persistence types and a historical edit chain with a trailing record", async () => {
    const file = openBinaryPresentation(original, context), old = Buffer.from(file.read("PowerPoint Document"));
    const current = Buffer.from(file.read("Current User")), originalEdit = current.readUInt32LE(16);
    const directory = old.subarray(old.readUInt32LE(originalEdit + 20), originalEdit);
    const latestDirectory = old.length, latestEdit = latestDirectory + directory.length;
    const document = Buffer.concat([old, directory, old.subarray(originalEdit, originalEdit + 36), Buffer.from([0, 0, 0x34, 0x12, 0, 0, 0, 0])]);
    document.writeUInt16LE(6001, old.readUInt32LE(originalEdit + 20) + 2);
    document.writeUInt32LE(originalEdit, latestEdit + 16);
    document.writeUInt32LE(latestDirectory, latestEdit + 20);
    current.writeUInt32LE(latestEdit, 16);
    const input = file.save(document, current);
    expect(pointers(streams(input)).edits).toEqual([latestEdit, originalEdit]);
    const output = await replacePresentationText(input, options, context);
    const next = pointers(streams(output.bytes));
    expect(next.edits).toEqual([latestEdit + 16, originalEdit + 16]);
    expect(next.data.readUInt32LE(originalEdit + 16 + 20)).toBe(old.readUInt32LE(originalEdit + 20) + 16);
    expect(next.data.subarray(-8)).toEqual(document.subarray(-8));
  });
  it.each([
    ["stale current edit", (_document: Buffer, user: Buffer) => user.writeUInt32LE(61064, 16)],
    ["stale directory", (document: Buffer) => document.writeUInt32LE(60968, 61080 + 20)],
    ["stale object", (document: Buffer) => document.writeUInt32LE(52362, 60984 + 12 + 14 * 4)],
    ["cyclic history", (document: Buffer) => document.writeUInt32LE(61080, 61080 + 16)],
    ["truncated record", (document: Buffer) => document.writeUInt32LE(document.length, 50274 + 4)],
    ["incomplete character coverage", (document: Buffer) => document.writeUInt32LE(8, 50298 + 8 + 24)],
    ["mixed character runs", (document: Buffer) => {
      // Two valid CFRuns covering the original nine code units: four plain, five bold.
      const runs = document.subarray(50330, 50348);
      runs.fill(0);
      runs.writeUInt32LE(4, 0);
      runs.writeUInt32LE(5, 8);
      runs.writeUInt32LE(1, 12);
      runs.writeUInt16LE(1, 16);
    }],
    ["incomplete paragraph coverage", (document: Buffer) => document.writeUInt32LE(8, 50298 + 8)],
    ["incomplete language coverage", (document: Buffer) => document.writeUInt32LE(8, 50348 + 8)],
    ["unsupported paragraph properties", (document: Buffer) => document.writeUInt32LE(0x100000, 50298 + 14)],
    ["unsupported text range", (document: Buffer) => document.writeUInt16LE(4063, 50370 + 2)]
  ] as const)("rejects %s without mutating input", async (_name, corrupt) => {
    const file = openBinaryPresentation(original, context);
    const document = Buffer.from(file.read("PowerPoint Document")), user = Buffer.from(file.read("Current User"));
    corrupt(document, user);
    const input = file.save(document, user), before = input.slice();
    await expect(replacePresentationText(input, options, context)).rejects.toMatchObject({ code: "unsupported-edit" });
    expect(Buffer.from(input).equals(before)).toBe(true);
  });
  it("honors cancellation and resource limits", async () => {
    const signal = AbortSignal.abort(new Error("cancelled"));
    await expect(replacePresentationText(original, options, { ...context, signal })).rejects.toThrow("cancelled");
    await expect(replacePresentationText(original, options, { ...context, xmlLimits: { ...context.xmlLimits, maxNodes: 10 } })).rejects.toThrow();
    await expect(replacePresentationText(original, options, { ...context, archiveLimits: { ...context.archiveLimits, maxEntryBytes: 61120 } })).rejects.toMatchObject({ code: "resource-limit" });
  });
  it("requires explicit, supported selection and an exact whole text match", async () => {
    await expect(replacePresentationText(original, { ...options, find: "Over" }, context)).rejects.toMatchObject({ code: "missing-selection" });
    await expect(replacePresentationText(original, { find: "Overview", with: "Revised", all: true }, context)).rejects.toMatchObject({ code: "unsupported-edit" });
    await expect(replacePresentationText(original, { ...options, with: "Two\nparagraphs" }, context)).rejects.toMatchObject({ code: "unsupported-edit" });
  });
});
