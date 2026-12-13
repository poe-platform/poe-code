import { readFileSync } from "node:fs";
import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument } from "../document.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { PdfFileSource } from "../source.js";
import {
  cosArray,
  cosBool,
  cosDict,
  cosName,
  cosNumber,
  cosStream,
  dictSet,
  type PdfPixelStorage
} from "../ast.js";
import { renderDisplayListToBitmap, renderOperationStreamWindow } from "../render/raster.js";

it.each(["group", "mask", "backdrop"])(
  "spills growing %s captures and preserves exact compositing",
  async (mode) => {
    const original = PdfDocument.create(),
      page = original.addPage(),
      nums = (values: number[]) => cosArray(values.map((n) => cosNumber(n)));
    dictSet(page.pageDict, "MediaBox", nums([0, 0, 16, 16]));
    const form = original.cos.allocateObject(
      cosStream(
        new TextEncoder().encode(
          (mode === "backdrop" ? "/B gs " : "") + "0.2 0.3 0.7 rg 0.125 0.25 12 12 re f ".repeat(80)
        ),
        {
          dict: cosDict({
            Type: cosName("XObject"),
            Subtype: cosName("Form"),
            BBox: nums([0, 0, 16, 16]),
            Resources: cosDict({ ExtGState: cosDict({ B: cosDict({ BM: cosName("Multiply") }) }) }),
            Group: cosDict({ S: cosName("Transparency"), I: cosBool(mode !== "backdrop") })
          })
        }
      )
    );
    dictSet(
      page.pageDict,
      "Resources",
      cosDict({
        XObject: cosDict({ F: form }),
        ExtGState: cosDict({
          A: cosDict({ ca: cosNumber(0.5) }),
          M: cosDict({ SMask: cosDict({ S: cosName("Luminosity"), G: form }) })
        })
      })
    );
    dictSet(
      page.pageDict,
      "Contents",
      original.cos.allocateObject(
        cosStream(
          new TextEncoder().encode(
            mode === "mask"
              ? "/M gs 1 0 0 rg 0 0 16 16 re f"
              : mode === "backdrop"
                ? "0 1 0 rg 0 0 16 16 re f /A gs /F Do"
                : "/F Do"
          )
        )
      )
    );
    const expected = renderDisplayListToBitmap(page.evaluateDisplayList(), {
      scale: 1,
      transparent: mode !== "backdrop"
    });
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/scratch");
    await writeFuseFile(fs, "/input", original.save());
    const index = { fs: fs, directory: "/scratch" },
      source = await PdfFileSource.open(fs, "/input"),
      document = await PdfRetainedDocument.open(source, index);
    const bytes = new Uint8Array(16 * 1024 * 1024);
    let end = 0;
    const storage: PdfPixelStorage = {
      allocate(n) {
        const at = end;
        end += n;
        return at;
      },
      async read(at, n) {
        return bytes.subarray(at, at + n);
      },
      async write(at, b) {
        bytes.set(b, at);
      }
    };
    const push = Array.prototype.push;
    Array.prototype.push = function <T>(this: T[], ...items: T[]): number {
      if (
        this.length + items.length > 64 &&
        items.some(
          (item) =>
            item &&
            typeof item === "object" &&
            "kind" in item &&
            "value" in item &&
            (item.kind === "path" ||
              item.kind === "image" ||
              item.kind === "glyph" ||
              item.kind === "group")
        )
      )
        throw new Error("Collected composite operations");
      return Reflect.apply(push, this, items) as number;
    };
    try {
      const retained = (await document.pages().next()).value!;
      const actual = await renderOperationStreamWindow(
        { width: 16, height: 16 },
        async function* () {
          for await (const event of retained.evaluateSteps(index, { imageStorage: storage }))
            if (!event.captured) yield event.operation;
        },
        { x: 0, y: 0, width: 16, height: 16 },
        { scale: 1, transparent: mode !== "backdrop" }
      );
      expect(actual.data).toEqual(expected.data);
    } finally {
      Array.prototype.push = push;
      await document.close();
      await source.close();
      expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    }
  }
);

it("replays capture snapshots using bounded borrowed reads and preserves storage references", async () => {
  const { StoredOperationsWriter, readStoredOperations } = await import("./stored-operations.js");
  const bytes = new Uint8Array(2 ** 20),
    scratch = new Uint8Array(4096);
  let end = 0,
    peak = 0;
  const storage: PdfPixelStorage = {
    allocate(n) {
      const at = end;
      end += n;
      return at;
    },
    async read(at, n) {
      peak = Math.max(peak, n);
      scratch.set(bytes.subarray(at, at + n));
      return scratch.subarray(0, n);
    },
    async write(at, b) {
      peak = Math.max(peak, b.length);
      bytes.set(b, at);
    }
  };
  const writer = new StoredOperationsWriter(storage);
  const operation = {
    kind: "path" as const,
    value: {
      segments: [],
      strokeWidth: 1,
      storedSegments: {
        kind: "stored-path" as const,
        storage,
        position: 0,
        count: 0,
        bounds: [Infinity, Infinity, -Infinity, -Infinity] as const
      }
    }
  };
  await writer.append(operation);
  const snapshot = writer.snapshot();
  for (let i = 0; i < 300; i++)
    await writer.append({ ...operation, value: { ...operation.value, strokeWidth: i } });
  let count = 0;
  for await (const value of readStoredOperations(snapshot)) {
    expect(value).toEqual(operation);
    expect(value.value).toHaveProperty("storedSegments.storage", storage);
    count++;
  }
  expect(count).toBe(1);
  for (let pass = 0; pass < 2; pass++) {
    count = 0;
    for await (const value of readStoredOperations(writer.snapshot())) {
      expect(value.kind).toBe("path");
      count++;
    }
    expect(count).toBe(301);
  }
  expect(peak).toBeLessThanOrEqual(4096);
});

it("preserves backing failures and cancellation during capture replay", async () => {
  const { StoredOperationsWriter, readStoredOperations } = await import("./stored-operations.js");
  const reason = { reason: "stop capture" },
    controller = new AbortController();
  const storage: PdfPixelStorage = {
    allocate() {
      return 0;
    },
    async read() {
      throw reason;
    },
    async write() {
      throw reason;
    }
  };
  const writer = new StoredOperationsWriter(storage),
    operation = { kind: "path" as const, value: { segments: [], strokeWidth: 1 } };
  await expect(writer.append(operation)).rejects.toBe(reason);
  const snapshot = { ...writer.snapshot(), position: 0, count: 1 };
  await expect(readStoredOperations(snapshot).next()).rejects.toBe(reason);
  controller.abort(reason);
  await expect(readStoredOperations(snapshot, controller.signal).next()).rejects.toBe(reason);
  await expect(
    new StoredOperationsWriter(storage, controller.signal).append(operation)
  ).rejects.toBe(reason);
});

it("round-trips numeric edge values and UTF-16 across record ranges", async () => {
  const { StoredOperationsWriter, readStoredOperations } = await import("./stored-operations.js");
  const bytes = new Uint8Array(32768);
  let end = 0,
    peak = 0;
  const storage: PdfPixelStorage = {
    allocate(n) {
      const at = end;
      end += n;
      return at;
    },
    async read(at, n) {
      peak = Math.max(peak, n);
      return bytes.subarray(at, at + n);
    },
    async write(at, b) {
      peak = Math.max(peak, b.length);
      bytes.set(b, at);
    }
  };
  const operation = {
    kind: "path" as const,
    value: {
      segments: [],
      strokeWidth: -0,
      blendMode: "🙂".repeat(2500) + "\ud800\u0000",
      fillAlpha: NaN
    }
  };
  const writer = new StoredOperationsWriter(storage);
  const small = { kind: "path" as const, value: { segments: [], fillAlpha: 0.5, strokeWidth: 1 } };
  await writer.append(small);
  await writer.append(operation);
  await writer.append(small);
  const actual = []; for await (const value of readStoredOperations(writer.snapshot())) actual.push(value);
  expect(actual).toEqual([small, operation, small]);
  expect(peak).toBeLessThanOrEqual(4096);
});

it("skips off-window fill records before deserializing while retaining strokes and paint order", async () => {
  const { StoredOperationsWriter, readStoredOperations } = await import("./stored-operations.js");
  const bytes = new Uint8Array(65536); let end = 0, readBytes = 0;
  const storage: PdfPixelStorage = {
    allocate(n) { const at = end; end += n; return at; },
    async write(at, b) { bytes.set(b, at); },
    async read(at, n) { readBytes += n; return bytes.subarray(at, at + n); }
  };
  const writer = new StoredOperationsWriter(storage);
  const fill = (x: number) => ({ kind: "path" as const, value: {
    segments: [{ kind: "rect" as const, x, y: 0, width: 2, height: 2 }],
    fillColor: { r: 0, g: 0, b: 0 }, strokeWidth: 0
  } });
  const visible = fill(1), outside = fill(100), stroke = { ...outside, value: { ...outside.value, strokeColor: { r: 1, g: 0, b: 0 }, strokeWidth: 200 } };
  await writer.append(outside);
  const outsideBytes = new DataView(bytes.buffer).getFloat64(8, true) + 16;
  await writer.append(visible); await writer.append(stroke);
  const full = []; for await (const op of readStoredOperations(writer.snapshot())) full.push(op);
  const fullBytes = readBytes; readBytes = 0;
  const selected = [];
  for await (const op of readStoredOperations(writer.snapshot(), undefined, [0, 0, 10, 10])) selected.push(op);
  expect(selected).toEqual([visible, stroke]);
  expect(full).toEqual([outside, visible, stroke]);
  expect(readBytes).toBe(fullBytes - outsideBytes);
});

it("allows timer cancellation while every indexed paint is outside the window", async () => {
  const { StoredOperationsWriter, readStoredOperations } = await import("./stored-operations.js");
  const bytes = new Uint8Array(1024 * 1024); let end = 0;
  const storage: PdfPixelStorage = {
    allocate(n) { const at = end; end += n; return at; },
    async write(at, data) { bytes.set(data, at); },
    async read(at, n) { return bytes.subarray(at, at + n); }
  };
  const writer = new StoredOperationsWriter(storage);
  // Exhaust the hard work budget even when every index block is culled quickly.
  for (let i = 0; i < 4096; i++) await writer.append({ kind: "path", value: {
    segments: [{ kind: "rect", x: 100, y: 100, width: 2, height: 2 }],
    fillColor: { r: 0, g: 0, b: 0 }, strokeWidth: 0
  } });
  const controller = new AbortController(), reason = new Error("stop skipping paints");
  const timer = setTimeout(() => controller.abort(reason), 0);
  try {
    await expect(readStoredOperations(writer.snapshot(), controller.signal, [0, 0, 10, 10]).next()).rejects.toBe(reason);
  } finally { clearTimeout(timer); }
});

it("grows the text capture index linearly and skips records with bounded borrowed block reads", async () => {
  const { StoredOperationsWriter, readStoredOperations } = await import("./stored-operations.js");
  const document = PdfDocument.load(readFileSync(new URL("../fixtures/index-text-40.pdf", import.meta.url)));
  const operations = document.getPage(0).evaluateDisplayList().operations!;
  const bytes = new Uint8Array(8 * 1024 * 1024), borrowed = new Uint8Array(4096);
  let end = 0, reads = 0, readBytes = 0;
  const storage: PdfPixelStorage = {
    allocate(n) { const at = end; end += n; return at; },
    async write(at, data) { bytes.set(data, at); },
    async read(at, n) {
      expect(n).toBeLessThanOrEqual(borrowed.length);
      reads++; readBytes += n;
      borrowed.set(bytes.subarray(at, at + n));
      return borrowed.subarray(0, n);
    }
  };
  const writer = new StoredOperationsWriter(storage), quarter = operations.length / 4;
  for (const operation of operations.slice(0, quarter)) await writer.append(operation);
  const small = writer.snapshot(), smallBytes = end;
  for (const operation of operations.slice(quarter)) await writer.append(operation);
  expect(end).toBeLessThan(smallBytes * 4.1);
  for (const snapshot of [small, writer.snapshot()]) {
    reads = 0; readBytes = 0;
    for await (const operation of readStoredOperations(snapshot, undefined, [1000, 1000, 1100, 1100])) {
      expect.fail(`Unexpected off-page ${operation.kind}`);
    }
    expect(reads).toBeLessThanOrEqual(Math.ceil(snapshot.count / 100));
    expect(readBytes).toBeLessThan(snapshot.count * 41);
  }
  // Full replay still includes spaces and all extraction metadata, in order.
  let count = 0;
  for await (const operation of readStoredOperations(writer.snapshot())) expect(operation).toEqual(operations[count++]);
  expect(count).toBe(operations.length);
});


it("reuses one capture page across sequential paints without changing earlier records", async () => {
  const { StoredOperationsWriter, readStoredOperations } = await import("./stored-operations.js");
  const bytes = new Uint8Array(1024 * 1024); let end = 0;
  const storage = { allocate(length: number) { const at = end; end += length; return at; },
    async write(at: number, data: Uint8Array) { bytes.set(data, at); },
    async read(at: number, length: number) { return bytes.subarray(at, at + length); } };
  const native = Uint8Array; let pages = 0;
  vi.stubGlobal("Uint8Array", new Proxy(native, { construct(target, args) {
    if (args[0] === 4096) pages++;
    return Reflect.construct(target, args);
  } }));
  let snapshot;
  try {
    const writer = new StoredOperationsWriter(storage);
    for (let i = 0; i < 100; i++) await writer.append({ kind: "path", value: {
      strokeWidth: 1, segments: [{ kind: "rect", x: i, y: 0, width: 1, height: 1 }], fillColor: { r: i / 100, g: 0, b: 0 }
    } });
    snapshot = writer.snapshot();
    expect(pages).toBe(1);
  } finally { vi.unstubAllGlobals(); }
  let count = 0;
  for await (const operation of readStoredOperations(snapshot!)) {
    expect(operation).toMatchObject({ kind: "path", value: { segments: [{ x: count }], fillColor: { r: count / 100 } } });
    count++;
  }
  expect(count).toBe(100);
});
