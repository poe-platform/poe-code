import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfFileSource } from "../source.js";
import { PdfMemoryBudget } from "../memory-budget.js";
import { openPdfObjectReader } from "./object-reader.js";
import { parseCosRangeObject, parseCosRangeValue } from "./range-parser.js";
import { recoverPdfReferences } from "./recovered-reference.js";
import { retireParsedValue } from "./parsed-memory.js";
import { PdfError } from "../errors.js";
import { recoveredBodies } from "./recovered-reference.js";
import { dictGet } from "../ast.js";

it.each(["references", "reader"])("retires discarded recovery bodies before returning %s", async route => {
  for (const count of [32, 256]) {
    const fs = createMemoryFuseFileSystem(), memoryBudget = new PdfMemoryBudget(16 * 1024 * 1024);
    const bytes = new Uint8Array(readFileSync(new URL(`../fixtures/recovery-memory-${count}.pdf`, import.meta.url)));
    await writeFuseFile(fs, "/input.pdf", bytes);
    const source = await PdfFileSource.open(fs, "/input.pdf", { memoryBudget });
    let live = 0;
    const retain = source.retainMemory.bind(source), release = source.releaseMemory.bind(source);
    vi.spyOn(source, "retainMemory").mockImplementation(bytes => { retain(bytes); live += bytes; });
    vi.spyOn(source, "releaseMemory").mockImplementation(bytes => { release(bytes); live -= bytes; });
    const held = await parseCosRangeObject(source, 15), heldBytes = live;
    const text = new TextDecoder("latin1").decode(bytes);
    const expectedTrailer = await parseCosRangeValue(source, text.lastIndexOf("trailer") + 7);
    const trailerBytes = live - heldBytes;
    retireParsedValue(expectedTrailer.value);
    const storage = { fs, directory: "/", memoryBudget };
    try {
      if (route === "references") {
        const crossReference = await recoverPdfReferences(source, storage, {});
        expect(live).toBe(heldBytes + trailerBytes);
        expect(crossReference.rootRef.objectNumber).toBe(1);
        expect(crossReference.trailer.entries).not.toHaveLength(0);
        await crossReference.index.close();
        retireParsedValue(crossReference.trailer);
      } else {
        const opened = await openPdfObjectReader(source, storage, { recovery: "repair", xref: { xrefMode: "qpdf" } });
        expect(live).toBe(heldBytes + trailerBytes);
        expect(opened.crossReference.revisionCount).toBe(0);
        expect(await opened.crossReference.index.get(count + 4)).toMatchObject({ type: "uncompressed" });
        await opened.close();
        retireParsedValue(opened.crossReference.trailer);
      }
      expect(live).toBe(heldBytes);
      expect(held.value.kind).toBe("dict");
      retireParsedValue(held.value);
      expect(live).toBe(0);
    } finally { await source.close(); }
    expect(memoryBudget.liveBytes).toBe(0);
    expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name))).toEqual(["input.pdf"]);
    await fs.destroy();
  }
});

it("keeps yielded recovery values charged and preserves latest-body ordering", async () => {
  const fs = createMemoryFuseFileSystem(), memoryBudget = new PdfMemoryBudget(1048576);
  const text = "%PDF-1.7\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n" +
    "2 0 obj << /Type /Pages /Count 0 /Kids [] >> endobj\n" +
    "3 0 obj << /Title (old) >> endobj\ntrailer << /Root 1 0 R >>\n" +
    "3 1 obj << /Title (new) >> endobj\ntrailer << /Root 1 0 R /Info 3 1 R >>";
  await writeFuseFile(fs, "/input.pdf", new TextEncoder().encode(text));
  const source = await PdfFileSource.open(fs, "/input.pdf", { memoryBudget });
  let live = 0;
  const retain = source.retainMemory.bind(source), release = source.releaseMemory.bind(source);
  vi.spyOn(source, "retainMemory").mockImplementation(bytes => { retain(bytes); live += bytes; });
  vi.spyOn(source, "releaseMemory").mockImplementation(bytes => { release(bytes); live -= bytes; });
  const storage = { fs, directory: "/", memoryBudget };
  const crossReference = await recoverPdfReferences(source, storage, {});
  const selectedBytes = live;
  try {
    expect(crossReference.infoRef).toMatchObject({ objectNumber: 3, generationNumber: 1 });
    const values = [];
    for await (const object of recoveredBodies(source, crossReference.index, storage, {})) values.push(object);
    expect(values.map(object => [object.objectNumber, object.generationNumber])).toEqual([[1, 0], [2, 0], [3, 1]]);
    expect(live).toBeGreaterThan(selectedBytes);
    expect(values[2]!.value.kind === "dict" && dictGet(values[2]!.value, "Title")).toMatchObject({ bytes: new TextEncoder().encode("new") });
    for (const object of values) {
      const before = live;
      retireParsedValue(object.value);
      expect(live).toBeLessThan(before);
    }
    expect(live).toBe(selectedBytes);
    retireParsedValue(crossReference.trailer);
    expect(live).toBe(0);
  } finally { await crossReference.index.close(); await source.close(); await fs.destroy(); }
  expect(memoryBudget.liveBytes).toBe(0);
});

it.each(["limit", "cancel", "read"])("cleans failed recovery without retiring caller values (%s)", async failure => {
  const fs = createMemoryFuseFileSystem(), memoryBudget = new PdfMemoryBudget(1048576);
  const controller = new AbortController(), reason = new PdfError("E_PARSE", "caller read stopped");
  await writeFuseFile(fs, "/input.pdf", new Uint8Array(readFileSync(new URL("../fixtures/recovery-memory-32.pdf", import.meta.url))));
  const source = await PdfFileSource.open(fs, "/input.pdf", { memoryBudget, chunkBytes: 128 });
  let live = 0, armed = false, allocations = 0, reads = 0;
  const retain = source.retainMemory.bind(source), release = source.releaseMemory.bind(source), read = source.read.bind(source);
  vi.spyOn(source, "retainMemory").mockImplementation(bytes => {
    retain(bytes); live += bytes;
    if (armed && failure === "cancel" && ++allocations === 40) controller.abort(reason);
  });
  vi.spyOn(source, "releaseMemory").mockImplementation(bytes => { release(bytes); live -= bytes; });
  vi.spyOn(source, "read").mockImplementation((...args) => {
    if (armed && failure === "read" && ++reads === 8) return Promise.reject(reason);
    return read(...args);
  });
  const held = await parseCosRangeObject(source, 15), heldBytes = live;
  const releaseAllowance = failure === "limit" ? memoryBudget.reserve(memoryBudget.maxMemoryBytes - memoryBudget.liveBytes) : undefined;
  armed = true;
  try {
    const pending = recoverPdfReferences(source, { fs, directory: "/", memoryBudget }, { signal: controller.signal });
    if (failure === "limit") await expect(pending).rejects.toMatchObject({ code: "E_LIMIT" });
    else await expect(pending).rejects.toBe(reason);
    expect(live).toBe(heldBytes);
    expect(held.value.kind).toBe("dict");
    retireParsedValue(held.value);
    expect(live).toBe(0);
    expect(await readFuseDirectory(fs, "/")).toHaveLength(1);
  } finally { releaseAllowance?.(); await source.close(); await fs.destroy(); }
  expect(memoryBudget.liveBytes).toBe(0);
});

it("retires a parsed body when its stream fails after value parsing", async () => {
  const fs = createMemoryFuseFileSystem(), memoryBudget = new PdfMemoryBudget(1048576);
  await writeFuseFile(fs, "/input", new TextEncoder().encode("1 0 obj << /Length 5 >> stream\nabc"));
  const source = await PdfFileSource.open(fs, "/input", { memoryBudget });
  const retain = vi.spyOn(source, "retainMemory"), release = vi.spyOn(source, "releaseMemory");
  try {
    await expect(parseCosRangeObject(source, 0)).rejects.toMatchObject({ code: "E_PARSE", message: "Missing endstream keyword in PDF stream object" });
    expect(retain.mock.calls.reduce((sum, [bytes]) => sum + bytes, 0)).toBe(release.mock.calls.reduce((sum, [bytes]) => sum + bytes, 0));
  } finally { await source.close(); await fs.destroy(); }
  expect(memoryBudget.liveBytes).toBe(0);
});
