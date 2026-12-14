import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import type { PdfPathSegment, PdfPixelStorage } from "../ast.js";
import { PdfFileSource } from "../source.js";
import { parseContentRangeEvents } from "./range-events.js";
import { StoredPathWriter, readStoredPath, readStoredPathBlocks, readStoredPathBlockSteps } from "./stored-path.js";
import { transformPathSegment } from "./path-transform.js";

function backing() {
  const bytes = new Uint8Array(2 ** 20); let end = 0, peak = 0;
  // Every read borrows the same scratch, detecting clients that retain it.
  const scratch = new Uint8Array(4096);
  const storage: PdfPixelStorage = {
    allocate(length) { const at = end; end += length; return at; },
    async read(at, length) { peak = Math.max(peak, length); scratch.set(bytes.subarray(at, at + length)); return scratch.subarray(0, length); },
    async write(at, value) { peak = Math.max(peak, value.byteLength); bytes.set(value, at); },
  };
  return { storage, peak: () => peak, allocated: () => end };
}

it.each([0, 1, 72, 73, 82, 83, 84, 165, 166, 167, 300])("allocates only populated path records and block links (%s segments)", async count => {
  const f = backing(), writer = new StoredPathWriter(f.storage);
  for (let i = 0; i < count; i++) await writer.append({ kind: "line", x: i, y: -i });
  const path = await writer.finish();
  expect(f.allocated()).toBe(count * 49 + Math.ceil(count / 83) * 8);
  const actual = [];
  for await (const segment of readStoredPath(path)) actual.push(segment);
  expect(actual).toEqual(Array.from({ length: count }, (_, i) => ({ kind: "line", x: i, y: -i })));
});

it("replays interleaved paths from bounded caller-backed blocks", async () => {
  const f = backing(), a = new StoredPathWriter(f.storage), b = new StoredPathWriter(f.storage);
  const expected: PdfPathSegment[] = [];
  for (let i = 0; i < 300; i++) {
    const segment: PdfPathSegment = {kind:"cubic", x1:i, y1:-i, x2:0.5, y2:8, x:2, y:3};
    expected.push(segment); await a.append(segment); await b.append({kind:"close"});
  }
  const first = await a.finish(), second = await b.finish();
  for (let pass = 0; pass < 2; pass++) {
    const actual = []; for await (const segment of readStoredPath(first)) actual.push(segment);
    expect(actual).toEqual(expected);
  }
  let count = 0; for await (const segment of readStoredPath(second)) { expect(segment).toEqual({kind:"close"}); count++; }
  expect(count).toBe(300); expect(f.peak()).toBeLessThanOrEqual(4096);
});

it("spills parser paths without accumulating segments and preserves path grammar", async () => {
  const text = "1 2 m 3 4 l 5 6 7 8 v 9 10 11 12 y h 1 2 3 4 re f " + "1 1 l ".repeat(2000) + "S";
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", new TextEncoder().encode(text));
  const source = await PdfFileSource.open(fs, "/input"), f = backing();
  try {
    let paths = 0;
    for await (const event of parseContentRangeEvents(source, {fs:fs, directory:"/scratch"}, {pathStorage:f.storage})) {
      if (event.kind !== "path-op") continue;
      expect(event.segments).toEqual([]); expect(event.storedSegments).toBeDefined();
      let count = 0; for await (const ignored of readStoredPath(event.storedSegments!)) { void ignored; count++; }
      expect(count).toBe(paths++ === 0 ? 6 : 2000);
    }
    expect(paths).toBe(2); expect(f.peak()).toBeLessThanOrEqual(4096);
  } finally { await source.close(); expect(await readFuseDirectory(fs, "/scratch")).toEqual([]); }
});

it.each([
  "0 0 12 12 re W n -1 0.2 0.1 1 15 1 cm 1 1 12 12 re f*",
  "[2 1] 1 d 2 w 1 J 2 j 2 2 m 10 2 l 10 10 l b*",
  "1 2 m 4 5 6 7 8 9 c 12 4 11 2 v 4 3 2 1 y h B",
  "/Pattern cs /P scn 1 1 12 12 re f",
])("preserves exact retained fill, clip, stroke and pattern pixels: %s", async content => {
  const { cosArray, cosDict, cosName, cosNumber, cosStream, dictSet } = await import("../ast.js");
  const { PdfDocument } = await import("../document.js");
  const { PdfRetainedDocument } = await import("../retained-document.js");
  const { renderDisplayListToBitmap, renderOperationStreamWindow } = await import("../render/raster.js");
  const document = PdfDocument.create(), page = document.addPage();
  const nums = (values: number[]) => cosArray(values.map(value => cosNumber(value)));
  dictSet(page.pageDict,"MediaBox",nums([0,0,16,16]));
  const pattern = cosStream(new TextEncoder().encode("1 0 0 rg 0 0 2 2 re f"), {dict:cosDict({
    Type:cosName("Pattern"),PatternType:cosNumber(1),PaintType:cosNumber(1),TilingType:cosNumber(1),
    BBox:nums([0,0,4,4]),XStep:cosNumber(4),YStep:cosNumber(4),Resources:cosDict(),
  })});
  dictSet(page.pageDict,"Resources",cosDict({Pattern:cosDict({P:document.cos.allocateObject(pattern)})}));
  dictSet(page.pageDict,"Contents",document.cos.allocateObject(cosStream(new TextEncoder().encode(content))));
  const expected = renderDisplayListToBitmap(page.evaluateDisplayList(),{scale:1,transparent:true});
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input",document.save());
  const source = await PdfFileSource.open(fs,"/input"), storage = {fs:fs,directory:"/scratch"};
  const retained = await PdfRetainedDocument.open(source,storage), f = backing();
  try {
    const retainedPage = (await retained.pages().next()).value!;
    const actual = await renderOperationStreamWindow({width:16,height:16}, async function* () {
      for await (const event of retainedPage.evaluateSteps(storage,{imageStorage:f.storage})) {
        if (event.operation.kind === "path") { expect(event.operation.value.segments).toEqual([]); expect(event.operation.value.storedSegments).toBeDefined(); }
        if (!event.captured) yield event.operation;
      }
    },{x:0,y:0,width:16,height:16},{scale:1,transparent:true});
    expect(actual.data).toEqual(expected.data);
  } finally { await retained.close(); await source.close(); expect(await readFuseDirectory(fs, "/scratch")).toEqual([]); }
});

it("preserves storage failures and cancellation identity", async () => {
  const f = backing(), reason = {reason:"stop path"}, controller = new AbortController();
  const writer = new StoredPathWriter(f.storage, controller.signal);
  await writer.append({kind:"move",x:1,y:2}); const path = await writer.finish();
  const work = readStoredPath(path, controller.signal); controller.abort(reason);
  await expect(work.next()).rejects.toBe(reason);
  expect(() => new StoredPathWriter(f.storage, controller.signal).append({kind:"close"})).toThrow(reason);
  const failed = new StoredPathWriter({...f.storage, write:async()=>{throw reason;}});
  await failed.append({kind:"close"}); await expect(failed.finish()).rejects.toBe(reason);
});

it("rasterizes a small stored fill and clip without rereading geometry per sample row", async () => {
  const { renderOperationStreamWindow } = await import("../render/raster.js");
  const f = backing(); let reads = 0;
  const storage = { ...f.storage, async read(...args: Parameters<PdfPixelStorage["read"]>) { reads++; return f.storage.read(...args); } };
  const writer = new StoredPathWriter(storage);
  await writer.append({ kind: "rect", x: 0, y: 0, width: 64, height: 64 });
  const storedSegments = await writer.finish();
  const result = await renderOperationStreamWindow({ width: 64, height: 64 }, async function* () {
    yield { kind: "path", value: { segments: [], storedSegments, strokeWidth: 0, fillColor: { r: 1, g: 0, b: 0 },
      clipPaths: [{ segments: [], storedSegments, fillRule: "nonzero" }] } };
  }, { x: 0, y: 0, width: 64, height: 64 }, { scale: 1, transparent: true });
  expect(result.data).toEqual(Uint8Array.from({ length: 64 * 64 * 4 }, (_, index) => index % 4 === 0 || index % 4 === 3 ? 255 : 0));
  // Fill winding and collapsed boundary coverage share one traversal; clipping owns the other.
  expect(reads).toBeLessThanOrEqual(2);
});

it("skips clipping geometry for a filled path outside the raster window", async () => {
  const { renderOperationStreamWindow } = await import("../render/raster.js");
  const f = backing(); let reads = 0;
  const storage = { ...f.storage, async read(...args: Parameters<PdfPixelStorage["read"]>) { reads++; return f.storage.read(...args); } };
  const writer = new StoredPathWriter(storage);
  await writer.append({ kind: "rect", x: 0, y: 0, width: 64, height: 64 });
  const storedSegments = await writer.finish();
  const result = await renderOperationStreamWindow({ width: 64, height: 64 }, async function* () {
    yield { kind: "path", value: { segments: [{ kind: "rect", x: 40, y: 40, width: 8, height: 8 }],
      strokeWidth: 0, fillColor: { r: 1, g: 0, b: 0 }, clipPaths: [{ segments: [], storedSegments, fillRule: "nonzero" }] } };
  }, { x: 0, y: 32, width: 16, height: 32 }, { scale: 1, transparent: true });
  expect(result.data).toEqual(new Uint8Array(16 * 32 * 4));
  expect(reads).toBe(0);
});

it("appends resident path segments without scheduling I/O", async () => {
  const f = backing(), writer = new StoredPathWriter(f.storage);
  expect(writer.append({ kind: "line", x: 1, y: 2 })).toBeUndefined();
  const path = await writer.finish();
  expect(path.count).toBe(1);
});

it("reuses caller scratch for sequential paths without changing retained geometry", async () => {
  const f = backing(), scratch = new Uint8Array(4096), paths = [];
  const storage: PdfPixelStorage = { ...f.storage, async write(at, bytes) {
    expect(bytes.buffer).toBe(scratch.buffer);
    await f.storage.write(at, bytes);
  } };
  for (let run = 0; run < 3; run++) {
    const writer = new StoredPathWriter(storage, undefined, scratch);
    for (let i = 0; i < 100; i++) await writer.append({ kind: "line", x: run, y: i });
    paths.push(await writer.finish());
  }
  scratch.fill(255);
  for (const [run, path] of paths.entries()) {
    const segments = [];
    for await (const segment of readStoredPath(path)) segments.push(segment);
    expect(segments).toEqual(Array.from({ length: 100 }, (_, y) => ({ kind: "line", x: run, y })));
  }
});


it("replays placed paths through captures and clip snapshots with bounded borrowed blocks", async () => {
  const { StoredOperationsWriter, readStoredOperations } = await import("./stored-operations.js");
  const { appendStoredClip, readStoredClips } = await import("./stored-clips.js");
  const f = backing(), writer = new StoredPathWriter(f.storage);
  const segments: PdfPathSegment[] = [
    { kind: "move", x: 1, y: 2 },
    { kind: "line", x: 3, y: 4 },
    { kind: "cubic", x1: 5, y1: 6, x2: 7, y2: 8, x: 9, y: 10 },
    { kind: "rect", x: 1, y: 2, width: 4, height: 5 },
    { kind: "close" }
  ];
  for (let i = 0; i < 20; i++) for (const segment of segments) await writer.append(segment);
  const path = { ...await writer.finish(), matrix: [-2, 0, 0, 3, 10, 20] as const,
    bounds: [-8, 26, 8, 50] as const };
  const expected: PdfPathSegment[] = Array.from({ length: 20 }, () => [
    { kind: "move", x: 8, y: 26 },
    { kind: "line", x: 4, y: 32 },
    { kind: "cubic", x1: 0, y1: 38, x2: -4, y2: 44, x: -8, y: 50 },
    { kind: "move", x: 8, y: 26 },
    { kind: "line", x: 0, y: 26 },
    { kind: "line", x: 0, y: 41 },
    { kind: "line", x: 8, y: 41 },
    { kind: "close" }, { kind: "close" }
  ] satisfies PdfPathSegment[]).flat();
  const capture = new StoredOperationsWriter(f.storage);
  await capture.append({ kind: "path", value: { segments: [], storedSegments: path, strokeWidth: 0,
    fillColor: { r: 1, g: 0, b: 0 } } });
  const clips = await appendStoredClip(f.storage, undefined, { segments: [], storedSegments: path, fillRule: "evenodd" });
  const captured = (await readStoredOperations(capture.snapshot()).next()).value!;
  if (captured.kind !== "path") throw new Error("Expected captured path");
  const clip = (await readStoredClips(clips).next()).value!;
  expect(clip.fillRule).toBe("evenodd");
  for (const stored of [path, captured.value.storedSegments!, clip.storedSegments!]) {
    const actual = [];
    for await (const segment of readStoredPath(stored)) {
      await f.storage.read(0, 4096); // Overwrite the capability's borrowed buffer between yields.
      actual.push(segment);
    }
    expect(actual).toEqual(expected);
  }
  const controller = new AbortController(), reason = new Error("stop placed path");
  const replay = readStoredPath(path, controller.signal);
  await replay.next(); controller.abort(reason);
  await expect(replay.next()).rejects.toBe(reason);
  expect(f.peak()).toBeLessThanOrEqual(4096);
});

it("rejects cancellation accepted while reading a path block before exposing it", async () => {
  const f = backing(), controller = new AbortController(), reason = new Error("cancel path read");
  const storage: PdfPixelStorage = { ...f.storage, async read(at, length) {
    const bytes = await f.storage.read(at, length);
    controller.abort(reason);
    return bytes;
  } };
  const writer = new StoredPathWriter(storage);
  await writer.append({ kind: "line", x: 1, y: 2 });
  const path = await writer.finish();
  await expect(readStoredPathBlocks(path, controller.signal).next()).rejects.toBe(reason);
});

it("replays placed glyph coordinates without temporary array iterators", async () => {
  const f = backing(), writer = new StoredPathWriter(f.storage);
  await writer.append({ kind: "move", x: 1, y: 2 });
  await writer.append({ kind: "line", x: 3, y: 4 });
  await writer.append({ kind: "cubic", x: 5, y: 6, x1: 7, y1: 8, x2: 9, y2: 10 });
  const path = { ...await writer.finish(), matrix: [2, 0.5, -0.25, 3, 10, 20] as const };
  const block = (await readStoredPathBlocks(path).next()).value!;
  const iterator = Array.prototype[Symbol.iterator];
  let arrays = 0;
  Array.prototype[Symbol.iterator] = function () { arrays++; return iterator.call(this); };
  const actual = [];
  try { for (const segment of block) actual.push(segment); }
  finally { Array.prototype[Symbol.iterator] = iterator; }
  expect(actual).toEqual([
    { kind: "move", x: 11.5, y: 26.5 },
    { kind: "line", x: 15, y: 33.5 },
    { kind: "cubic", x: 18.5, y: 40.5, x1: 22, y1: 47.5, x2: 25.5, y2: 54.5 }
  ]);
  expect(arrays).toBe(0);
});

it.each([
  [1, 0, 0, 1, 0, 0], [-2, 0, 0, 3, 10, 20],
  [0, 1, -1, 0, 0, 0], [2, 1e-7, -1e-7, 3, 1e20, -1e20],
  [0, -0, -0, 0, -0, -0], [Infinity, 0, 0, -Infinity, NaN, 0]
] as const)("matches shared path transforms for matrix %j", async (...matrix) => {
  const f = backing(), writer = new StoredPathWriter(f.storage);
  const segments: PdfPathSegment[] = [
    { kind: "move", x: -0, y: 2 }, { kind: "line", x: 1e100, y: -1e-100 },
    { kind: "cubic", x: 3, y: 4, x1: -5, y1: 6, x2: 7, y2: -8 },
    { kind: "rect", x: 1, y: 2, width: -3, height: 4 }, { kind: "close" }
  ];
  for (const segment of segments) await writer.append(segment);
  const actual = [];
  for await (const segment of readStoredPath({ ...await writer.finish(), matrix })) actual.push(segment);
  expect(actual).toEqual(segments.flatMap(segment => transformPathSegment(segment, matrix)));
});

it("captures coordinates once while preserving curve and negative rectangle bounds", async () => {
  const f = backing(), writer = new StoredPathWriter(f.storage);
  let reads = 0;
  const segment: PdfPathSegment = {
    kind: "cubic", get x() { reads++; return -0; }, get y() { reads++; return 2; },
    get x1() { reads++; return -5; }, get y1() { reads++; return 9; },
    get x2() { reads++; return 12; }, get y2() { reads++; return -8; }
  };
  writer.append(segment);
  writer.append({ kind: "rect", x: 3, y: 4, width: -20, height: -30 });
  const path = await writer.finish(), actual = [];
  for await (const item of readStoredPath(path)) actual.push(item);
  expect(actual).toEqual([
    { kind: "cubic", x: -0, y: 2, x1: -5, y1: 9, x2: 12, y2: -8 },
    { kind: "rect", x: 3, y: 4, width: -20, height: -30 }
  ]);
  expect(path.bounds).toEqual([-17, -26, 12, 9]);
  expect(reads).toBe(6);
});


it("reads bounded path blocks without scheduling async generator resumes", async () => {
  const f = backing(), writer = new StoredPathWriter(f.storage);
  const expected: PdfPathSegment[] = Array.from({ length: 300 }, (_, i) => ({ kind: "line", x: i, y: -i }));
  for (const segment of expected) await writer.append(segment);
  const path = await writer.finish();
  const prototype = Object.getPrototypeOf(Object.getPrototypeOf((async function* () {})()));
  const next = vi.spyOn(prototype, "next");
  const actual: PdfPathSegment[] = [];
  let resumes: number;
  try {
    for (const request of readStoredPathBlockSteps(path)) for (const segment of await request()) actual.push(segment);
    resumes = next.mock.calls.length;
  } finally { next.mockRestore(); }
  expect(actual).toEqual(expected);
  expect(f.peak()).toBeLessThanOrEqual(4096);
  expect(resumes).toBe(0);
});


it("defers path I/O until requested and rejects cancellation before reading", async () => {
  const f = backing(), read = vi.spyOn(f.storage, "read"), writer = new StoredPathWriter(f.storage);
  writer.append({ kind: "close" });
  const path = await writer.finish(), controller = new AbortController(), reason = new Error("cancel deferred path read");
  const steps = readStoredPathBlockSteps(path, controller.signal), step = steps.next();
  if (step.done) throw new Error("Expected path read");
  expect(read).not.toHaveBeenCalled();
  controller.abort(reason);
  await expect(step.value()).rejects.toBe(reason);
  expect(read).not.toHaveBeenCalled();
  steps.return();
});

it.each([false, true])("preserves cancellation over a truncated block read (direct=%s)", async direct => {
  const f = backing(), controller = new AbortController(), reason = new Error("cancel truncated path read");
  const storage: PdfPixelStorage = { ...f.storage, async read(at, length) {
    const bytes = await f.storage.read(at, length);
    controller.abort(reason);
    return bytes.subarray(0, length - 1);
  } };
  const writer = new StoredPathWriter(storage);
  writer.append({ kind: "line", x: 1, y: 2 });
  const path = await writer.finish();
  if (direct) {
    const steps = readStoredPathBlockSteps(path, controller.signal), step = steps.next();
    if (step.done) throw new Error("Expected path read");
    await expect(step.value()).rejects.toBe(reason);
    steps.return();
  } else await expect(readStoredPathBlocks(path, controller.signal).next()).rejects.toBe(reason);
});

it("preserves double precision across compact block boundaries for every segment kind", async () => {
  const f = backing(), writer = new StoredPathWriter(f.storage);
  const values = [-0, Number.MIN_VALUE, Number.MAX_VALUE, -Infinity, Infinity, NaN, Math.PI, 1 + Number.EPSILON];
  const expected: PdfPathSegment[] = [];
  for (let i = 0; i < 250; i++) {
    const x = values[i % values.length]!, y = values[(i + 1) % values.length]!;
    const segments: PdfPathSegment[] = [
      { kind: "close" }, { kind: "move", x, y }, { kind: "line", x, y },
      { kind: "rect", x, y, width: x, height: y },
      { kind: "cubic", x, y, x1: y, y1: x, x2: x, y2: y }
    ];
    const segment = segments[i % segments.length]!;
    expected.push(segment);
    await writer.append(segment);
  }
  const actual = [];
  for await (const segment of readStoredPath(await writer.finish())) actual.push(segment);
  expect(actual).toEqual(expected);
  expect(f.allocated()).toBe(250 * 49 + 4 * 8);
  expect(f.peak()).toBeLessThanOrEqual(4096);
});

it("rejects an invalid compact path tag", async () => {
  const f = backing(), writer = new StoredPathWriter(f.storage);
  writer.append({ kind: "close" });
  const path = await writer.finish();
  await f.storage.write(path.position + 8, Uint8Array.of(255));
  await expect(readStoredPath(path).next()).rejects.toThrow("Invalid PDF path record");
});

it("decodes resident path blocks without resuming a generator per segment", async () => {
  const f = backing(), writer = new StoredPathWriter(f.storage);
  const expected: PdfPathSegment[] = Array.from({ length: 80 }, (_, i) => ({
    kind: "cubic", x: i, y: -i, x1: i + 0.25, y1: i + 0.5, x2: -i, y2: i
  }));
  for (const segment of expected) await writer.append(segment);
  const block = (await readStoredPathBlocks(await writer.finish()).next()).value!;
  const prototype = Object.getPrototypeOf(Object.getPrototypeOf((function* () {})()));
  const next = vi.spyOn(prototype, "next");
  let actual: PdfPathSegment[], resumes: number;
  try { actual = Array.from(block); resumes = next.mock.calls.length; }
  finally { next.mockRestore(); }
  expect(actual).toEqual(expected);
  expect(resumes).toBe(0);
});


it("keeps resident block cursors independent and closes them on return or failure", async () => {
  const f = backing(), writer = new StoredPathWriter(f.storage);
  writer.append({ kind: "rect", x: 1, y: 2, width: 3, height: 4 });
  writer.append({ kind: "line", x: 7, y: 8 });
  const controller = new AbortController(), reason = new Error("stop resident block");
  const block = (await readStoredPathBlocks({ ...await writer.finish(), matrix: [-1, 0, 0, 1, 0, 0] }, controller.signal).next()).value!;
  const left = block[Symbol.iterator](), right = block[Symbol.iterator]();
  expect(left.next()).toEqual(right.next());
  left.return!();
  expect(left.next().done).toBe(true);
  expect(right.next().value).toEqual({ kind: "line", x: -4, y: 2 });
  expect(right.next().value).toEqual({ kind: "line", x: -4, y: 6 });
  expect(right.next().value).toEqual({ kind: "line", x: -1, y: 6 });
  expect(right.next().value).toEqual({ kind: "close" });
  controller.abort(reason);
  expect(() => right.next()).toThrow(reason);
  expect(right.next().done).toBe(true);
  const fresh = block[Symbol.iterator]();
  expect(() => fresh.next()).toThrow(reason);
  expect(fresh.next().done).toBe(true);
});

it("shares the resident decoder between independently positioned block cursors", async () => {
  const f = backing(), writer = new StoredPathWriter(f.storage);
  for (let i = 0; i < 100; i++) await writer.append({ kind: "line", x: i, y: -i });
  const blocks = [];
  for await (const block of readStoredPathBlocks(await writer.finish())) blocks.push(block);
  const first = blocks[0]![Symbol.iterator](), second = blocks[1]![Symbol.iterator]();
  expect(first.next()).toEqual({ done: false, value: { kind: "line", x: 0, y: -0 } });
  expect(second.next()).toEqual({ done: false, value: { kind: "line", x: 83, y: -83 } });
  expect(first.next).toBe(second.next);
  expect(first.return).toBe(second.return);
});
