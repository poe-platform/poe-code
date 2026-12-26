import {createHash} from "node:crypto";
import {afterEach, expect, it, vi} from "vitest";
import {createMemoryFuseFileSystem, readFuseDirectory} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {convertToOutput} from "./engine.js";
import {ExecutionContext} from "./execution.js";

afterEach(() => vi.restoreAllMocks());

it.each([undefined, 16384])("bounds retained prose operations with cache %s", async cacheBytes => {
  const paragraphs = 64;
  const input = Array.from({length: paragraphs}, (_, i) => `Record ${i} café simple prose.`).join("\n\n") + "\n";
  const expected = Array.from({length: paragraphs}, (_, i) => `<p>Record ${i} café simple prose.</p>\n`).join("");
  const fs = createMemoryFuseFileSystem(), counts = {read: 0, write: 0, allocate: 0};
  vi.spyOn(ExecutionContext.prototype, "acquire").mockRejectedValue(new Error("Whole input acquisition forbidden"));
  const open = vi.spyOn(fs, "createAnonymous");
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write, allocate = PagedStorage.prototype.allocate;
  vi.spyOn(PagedStorage.prototype, "read").mockImplementation(function (this: PagedStorage, ...args) {counts.read++; return read.apply(this, args);});
  vi.spyOn(PagedStorage.prototype, "write").mockImplementation(function (this: PagedStorage, ...args) {counts.write++; return write.apply(this, args);});
  vi.spyOn(PagedStorage.prototype, "allocate").mockImplementation(function (this: PagedStorage, ...args) {counts.allocate++; return allocate.apply(this, args);});
  const hash = createHash("sha256");
  await convertToOutput([{bytes: new TextEncoder().encode(input)}], {from: "commonmark", to: "html", wrap: "none"}, {
    workingFiles: {fs, directory: "/", ...(cacheBytes === undefined ? {} : {cacheBytes})}, yield: async () => {},
    output: {async write(bytes) {hash.update(bytes);}, async close() {}, async abort() {}}
  });
  expect(hash.digest("hex")).toBe(createHash("sha256").update(expected).digest("hex"));
  if (cacheBytes === undefined) expect(open).not.toHaveBeenCalled(); else expect(open).toHaveBeenCalled();
  expect(await readFuseDirectory(fs, "/")).toEqual([]);
  // Previously 46,906 reads, 24,646 writes and 19,007 allocations.
  expect(counts.read).toBeLessThan(paragraphs * 650);
  expect(counts.write).toBeLessThan(paragraphs * 330);
  expect(counts.allocate).toBeLessThan(paragraphs * 240);
});
