import {afterEach, expect, it, vi} from "vitest";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {defaultStorageCacheBytes, IntegerTable, PagedStorage} from "@poe-code/safe-fs/storage";
import {convertToOutput} from "./engine.js";
import {ExecutionContext} from "./execution.js";
import {openEpubXml} from "./epub-retained-xml.js";

afterEach(() => vi.restoreAllMocks());

it.each([undefined, 16384, 32768])("inherits storage and table defaults while preserving explicit cache %s", async cacheBytes => {
  const fs = createMemoryFuseFileSystem();
  const reference = new PagedStorage({fs, cwd: "/", env: {}, signal: new AbortController().signal});
  const table = new IntegerTable(reference);
  const append = PagedStorage.prototype.append, set = IntegerTable.prototype.set;
  let pages = 0, tables = 0, output = "";
  vi.spyOn(PagedStorage.prototype, "append").mockImplementation(function (this: PagedStorage, ...args) {
    expect(Reflect.get(this, "maxPages") * Reflect.get(this, "pageBytes")).toBe(cacheBytes ?? defaultStorageCacheBytes);
    pages++;
    return append.apply(this, args);
  });
  vi.spyOn(IntegerTable.prototype, "set").mockImplementation(function (this: IntegerTable, ...args) {
    expect(Reflect.get(this, "maxEntries")).toBe(Reflect.get(table, "maxEntries"));
    tables++;
    return set.apply(this, args);
  });
  try {
    await convertToOutput([{chunks: [new TextEncoder().encode('{"pandoc-api-version":[1,23,1,2],"meta":{"2":{"t":"MetaString","c":"test"}},"blocks":[{"t":"Para","c":[{"t":"Str","c":"hello"}]}]}')]}], {from: "json", to: "plain"}, {
      workingFiles: {fs, directory: "/", ...(cacheBytes === undefined ? {} : {cacheBytes})}, yield: async () => {},
      output: {async write(bytes) {output += new TextDecoder().decode(bytes);}, async close() {}, async abort() {}}
    });
    expect(output).toBe("hello\n");
    expect(pages).toBeGreaterThan(0); expect(tables).toBeGreaterThan(0);
  } finally {await reference.close();}
});

it.each([undefined, 32768])("charges the effective EPUB XML cache budget %s", async cacheBytes => {
  const fs = createMemoryFuseFileSystem();
  const context = new ExecutionContext("read", {workingFiles: {fs, directory: "/", ...(cacheBytes === undefined ? {} : {cacheBytes})}, yield: async () => {}});
  const charge = vi.spyOn(context, "charge");
  const append = PagedStorage.prototype.append;
  const capacities = new Set<number>();
  const appendSpy = vi.spyOn(PagedStorage.prototype, "append").mockImplementation(function (this: PagedStorage, ...args) {
    capacities.add(Reflect.get(this, "maxPages") * Reflect.get(this, "pageBytes"));
    return append.apply(this, args);
  });
  try {
    await openEpubXml([new TextEncoder().encode("<html/>")], "chapter.xml", context);
    expect(appendSpy).toHaveBeenCalled();
    expect([...capacities]).toEqual([cacheBytes ?? defaultStorageCacheBytes]);
    expect(charge).toHaveBeenCalledWith("retainedBytes", 2 * (cacheBytes ?? defaultStorageCacheBytes) + 8192);
  } finally {await context.close();}
});

it.each([undefined, 32768])("rejects an EPUB XML budget below its effective cache reservation %s before pulling input", async cacheBytes => {
  const fs = createMemoryFuseFileSystem();
  const context = new ExecutionContext("read", {
    workingFiles: {fs, directory: "/", ...(cacheBytes === undefined ? {} : {cacheBytes})},
    limits: {retainedBytes: 2 * (cacheBytes ?? defaultStorageCacheBytes) + 8192 - 1}, yield: async () => {}
  });
  const next = vi.fn(async () => ({done: false as const, value: new TextEncoder().encode("<html/>")}));
  const close = vi.fn(async () => ({done: true as const, value: undefined}));
  try {
    await expect(openEpubXml({[Symbol.asyncIterator]: () => ({next, return: close})}, "chapter.xml", context)).rejects.toMatchObject({code: "E_LIMIT"});
    expect(next).not.toHaveBeenCalled(); expect(close).toHaveBeenCalledTimes(1);
  } finally {await context.close();}
});
