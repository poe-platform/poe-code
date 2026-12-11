import { beforeEach, expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs/core";
import { defaultStorageCacheBytes, type PagedStorage } from "@poe-code/safe-fs/storage";
import { openRetainedXml } from "./retained-xml.js";
import { openRetainedXmlDocument } from "./retained-xml-document.js";
import { stageRetainedXmlEdits } from "./retained-xml-edits.js";
import { literal } from "./retained-values.js";
import type { ByteSource } from "@poe-code/office-package";

const storage = vi.hoisted(() => ({ instances: [] as PagedStorage[], capacities: [] as (number | undefined)[] }));
vi.mock("@poe-code/safe-fs/storage", async importOriginal => {
  const actual = await importOriginal<typeof import("@poe-code/safe-fs/storage")>();
  return { ...actual, PagedStorage: class extends actual.PagedStorage {
    constructor(...args: ConstructorParameters<typeof actual.PagedStorage>) {
      super(...args);
      storage.instances.push(this); storage.capacities.push(args[1]);
    }
  } };
});
beforeEach(() => { storage.instances.length = 0; storage.capacities.length = 0; });

async function collect(source: ByteSource) {
  const chunks = []; for await (const bytes of source) chunks.push(bytes);
  return Buffer.concat(chunks).toString("utf8");
}
function resident(store: PagedStorage) {
  const pages = Reflect.get(store, "pages") as Map<number, { bytes: Uint8Array }>;
  return [...pages.values()].reduce((sum, page) => sum + page.bytes.byteLength, 0);
}
function checkBudgets(cacheBytes: number | undefined) {
  const effective = cacheBytes ?? defaultStorageCacheBytes;
  expect(storage.capacities).toEqual(storage.instances.map(() => cacheBytes === undefined ? undefined : cacheBytes / 16384));
  for (const store of storage.instances) {
    expect(Reflect.get(store, "maxPages") * 16384).toBe(effective);
    expect(resident(store)).toBeLessThanOrEqual(effective);
  }
}

it.each([undefined, 16384, 49152])("uses the effective budget for XML, indexes and markup scratch: %s", async cacheBytes => {
  const fs = createMemoryFuseFileSystem(), opened = vi.spyOn(fs, "createAnonymous"), released = vi.spyOn(fs, "release");
  const workingStorage = { fs, directory: "/", ...(cacheBytes === undefined ? {} : { cacheBytes }) };
  const payload = "x".repeat(20000);
  const document = await openRetainedXmlDocument(literal(`<root xmlns:p="urn:p"><p:child>${payload}</p:child></root>`), { workingStorage });
  try {
    expect(storage.instances).toHaveLength(2);
    checkBudgets(cacheBytes);
    expect(storage.instances.reduce((sum, store) => sum + resident(store), 0)).toBeLessThanOrEqual(2 * (cacheBytes ?? defaultStorageCacheBytes));
    for await (const child of document.children(document.root)) {
      expect(await collect(document.markup(child, true))).toBe(`<p:child xmlns:p="urn:p">${payload}</p:child>`);
    }
    expect(storage.instances).toHaveLength(3);
    checkBudgets(cacheBytes);
    expect(resident(storage.instances[2]!)).toBe(0);
    if (cacheBytes === 16384) expect(opened).toHaveBeenCalled();
  } finally { await document.close(); }
  expect(storage.instances.map(resident)).toEqual([0, 0, 0]);
  expect(released.mock.calls.length).toBeGreaterThanOrEqual(opened.mock.calls.length);
  expect(await readFuseDirectory(fs, "/")).toEqual([]);
});

it.each([undefined, 16384, 49152])("uses the effective budget while staging and validating edits: %s", async cacheBytes => {
  const fs = createMemoryFuseFileSystem(), opened = vi.spyOn(fs, "createAnonymous");
  const workingStorage = { fs, directory: "/", ...(cacheBytes === undefined ? {} : { cacheBytes }) };
  const payload = "x".repeat(20000);
  const result = await stageRetainedXmlEdits(literal(`<root>${payload}</root>`), async function* () {
    yield { range: { start: 6, length: payload.length }, replacement: literal(payload + "changed") };
  }, { workingStorage });
  try {
    expect(await collect(result.bytes())).toBe(`<root>${payload}changed</root>`);
    expect(storage.instances).toHaveLength(6);
    checkBudgets(cacheBytes);
    // Only staged output remains resident after both admission documents close.
    expect(storage.instances.filter(store => resident(store) > 0)).toEqual([storage.instances[1]]);
    if (cacheBytes === 16384) expect(opened).toHaveBeenCalled();
  } finally { await result.close(); }
  expect(storage.instances.every(store => resident(store) === 0)).toBe(true);
  expect(await readFuseDirectory(fs, "/")).toEqual([]);
});

it.each([0, -1, 16383, 16385, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])("rejects supplied invalid XML cache budgets before reading: %s", async cacheBytes => {
  const fs = createMemoryFuseFileSystem();
  let consumed = false;
  async function* source() { consumed = true; yield* literal("<root/>"); }
  await expect(openRetainedXml(source(), { workingStorage: { fs, directory: "/", cacheBytes } })).rejects.toMatchObject({ code: "invalid-value" });
  expect(consumed).toBe(false);
  expect(storage.instances).toHaveLength(0);
});
