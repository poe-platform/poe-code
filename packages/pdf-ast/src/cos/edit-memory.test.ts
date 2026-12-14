import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { cosDict, cosRef } from "../ast.js";
import { serializeRetainedCosDocumentChunks } from "./retained-writer.js";
import { PdfMemoryBudget } from "../memory-budget.js";
import { PdfMutableObjectStore } from "./mutable-object-store.js";

it("admits writer buffers before producing output and releases on return", async () => {
  const fs = createMemoryFuseFileSystem();
  for (const maximum of [0, 1048576]) {
    const memoryBudget = new PdfMemoryBudget(maximum);
    const output = serializeRetainedCosDocumentChunks({ objects: [], rootRef: cosRef(1) }, { fs, directory: "/", memoryBudget });
    if (!maximum) await expect(output.next()).rejects.toThrow("working-memory");
    else { expect((await output.next()).value).toBeInstanceOf(Uint8Array); expect(memoryBudget.liveBytes).toBeGreaterThan(0); }
    await output.return();
    expect(memoryBudget.liveBytes).toBe(0);
  }
  await fs.destroy();
});

it("admits retained edit state before consuming stream payloads", async () => {
  const fs = createMemoryFuseFileSystem(), memoryBudget = new PdfMemoryBudget(0);
  const store = new PdfMutableObjectStore({ fs, directory: "/", memoryBudget });
  let consumed = false;
  try {
    await expect(store.set({ objectNumber: 1, generationNumber: 0, value: cosDict({}), stream: { length: 1,
      chunks: (async function* () { consumed = true; yield Uint8Array.of(1); })() } })).rejects.toThrow("working-memory");
    expect(consumed).toBe(false);
  } finally { await store.close(); await fs.destroy(); }
  expect(memoryBudget.liveBytes).toBe(0);
});

it("spills edits larger than the budget and cleans up after cancellation", async () => {
  const fs = createMemoryFuseFileSystem(), memoryBudget = new PdfMemoryBudget(131072), controller = new AbortController();
  const store = new PdfMutableObjectStore({ fs, directory: "/", memoryBudget }, { signal: controller.signal });
  try {
    const bytes = new Uint8Array(262144).fill(37);
    await store.set({ objectNumber: 1, generationNumber: 0, value: cosDict({}), stream: { length: bytes.length, chunks: [bytes] } });
    expect(memoryBudget.liveBytes).toBeGreaterThan(0);
    const object = (await store.get(1))!;
    let length = 0;
    for await (const chunk of object.stream!.chunks) { expect(chunk.every(byte => byte === 37)).toBe(true); length += chunk.length; }
    expect(length).toBe(bytes.length);
    const reason = new Error("cancel edits"); controller.abort(reason);
    await expect(store.get(1)).rejects.toBe(reason);
  } finally { await store.close(); await fs.destroy(); }
  expect(memoryBudget.liveBytes).toBe(0);
});

it("keeps simultaneous edit stores within the same allowance", async () => {
  // Each store admits 32 KiB of scratch plus bookkeeping. Two empty stores can
  // fit in 96 KiB after paging improvements, so allow one writer at a time.
  // Parsing values has its own additional allowance, exercised above.
  const fs = createMemoryFuseFileSystem(), memoryBudget = new PdfMemoryBudget(65536);
  const first = new PdfMutableObjectStore({ fs, directory: "/", memoryBudget });
  const second = new PdfMutableObjectStore({ fs, directory: "/", memoryBudget });
  const object = { objectNumber: 1, generationNumber: 0, value: cosDict({}) };
  try {
    await first.set(object);
    await expect(second.set(object)).rejects.toThrow("working-memory");
    await first.close();
    await expect(second.set(object)).resolves.toBeUndefined();
  } finally { await first.close(); await second.close(); await fs.destroy(); }
  expect(memoryBudget.liveBytes).toBe(0);
});
