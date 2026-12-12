import * as fuse from "@poe-code/safe-fs/core";
import {afterEach, expect, it, vi} from "vitest";
import { readFuseFile, createMemoryFuseFileSystem, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/core";
import {defaultStorageCacheBytes, PagedStorage} from "@poe-code/safe-fs/storage";
import {createZipCodec} from "@poe-code/office-package/zip";
import {createCompressionCodec} from "@poe-code/compression";
import {readDocument, convert, convertToOutput} from "./engine.js";
import {createPandocCommand} from "./command.js";

afterEach(() => vi.restoreAllMocks());

const encoder = new TextEncoder();
const zip = createZipCodec({compression: createCompressionCodec(), yieldTurn: async () => {}, fail(message) {throw new Error(message);}});
const zipLimits = {maxArchiveBytes: 2 * defaultStorageCacheBytes, maxEntryBytes: 2 * defaultStorageCacheBytes, maxTotalBytes: 2 * defaultStorageCacheBytes, maxMembers: 20, maxPathBytes: 1024, maxDepth: 16, maxPaxBytes: 1024, maxTextBytes: 1024, chunkSize: 4096};
it.each([
  ['<p style="direction:rtl">Text</p>', false],
  ['<p><span style="direction:rtl;unicode-bidi:isolate">Text</span><bdo dir="rtl">Override</bdo></p>', false],
  ['<p style=" DIRECTION : rtl ; direction: ltr ; unicode-bidi:isolate; ">Text</p>', false],
  ['<p style=" ; ">Text</p>', false],
  ['<p style="direction:rtl;color:red">Text</p>', true],
  ['<p style="direction:rtl;invalid">Text</p>', true],
  ['<style>p {direction:rtl}</style><p>Text</p>', true],
  ['<link rel="stylesheet" href="style.css"/><p>Text</p>', true]
] as const)("reports actual inline CSS loss in buffered and retained EPUB: %s", async (content, loss) => {
  const bytes = await publication(0, content);
  for (const retained of [false, true]) {
    const fs = createMemoryFuseFileSystem();
    const result = await convert([retained ? {chunks: [bytes]} : {bytes}], {from: "epub", to: "json"}, {yield: async () => {}, ...(retained ? {workingFiles: {fs, directory: "/", cacheBytes: 16384}} : {})});
    expect(result.diagnostics.some(d => d.message === "Unsupported EPUB CSS styling/layout loss")).toBe(loss);
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
  }
});
async function publication(size = 256 * 1024, content = "<p>Streamed book.</p>", mimetype = encoder.encode("application/epub+zip"), extraManifest = "", extraFiles: Record<string, Uint8Array> = {}) {
  const files = {
    mimetype,
    "META-INF/container.xml": encoder.encode('<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="package.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'),
    "package.opf": encoder.encode('<package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Stored book</dc:title></metadata><manifest>' + extraManifest + '<item id="chapter" href="chapter.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="chapter"/></spine></package>'),
    "chapter.xhtml": encoder.encode(`<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Chapter</title></head><body>${content}</body></html>`),
    "unused.bin": new Uint8Array(size).fill(91),
    ...extraFiles
  };
  const signal = new AbortController().signal;
  const entries = await Promise.all(Object.entries(files).map(([name, bytes]) => zip.makeZipEntry(name, bytes, {modified: new Date("1980-01-01T00:00:00Z"), mode: 0o100644, directory: false, symlink: false, compression: "store"}, zipLimits, signal)));
  return zip.writeZipArchive({entries, comment: new Uint8Array()}, zipLimits, signal);
}

it("stores large streamed EPUB input and unused expanded members only in the supplied backing filesystem", async () => {
  const bytes = await publication();
  const fs = createMemoryFuseFileSystem();
  const open = vi.spyOn(fs, "createAnonymous");
  vi.spyOn(fuse, "readFuseFile").mockRejectedValue(new Error("whole-file reads forbidden"));
  const storageRead = vi.spyOn(PagedStorage.prototype, "read");
  let closed = false;
  const chunks = (async function* () {try {for(let offset = 0; offset < bytes.length; offset += 4096) yield bytes.subarray(offset, offset + 4096);} finally {closed = true;}})();
  try {
    const document = await readDocument({chunks}, {from: "epub"}, {workingFiles: {fs, directory: "/", cacheBytes: 16384}, limits: {retainedBytes: 128 * 1024}, yield: async () => {}});
    expect(document.blocks).toMatchObject([{t: "Div", c: [expect.anything(), [{t: "Para", c: [{t: "Str", c: "Streamed"}, {t: "Space"}, {t: "Str", c: "book."}]}]]}]);
    expect(open).toHaveBeenCalled();
    expect(Math.max(...storageRead.mock.calls.map(([, length]) => length))).toBeLessThanOrEqual(65536);
    expect(closed).toBe(true);
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
  } finally {storageRead.mockRestore();}
});

it("reads referenced chapters larger than a storage page without lowering format limits", async () => {
  const text = "long chapter ".repeat(2000);
  const bytes = await publication(0, `<p>${text}</p>`);
  const fs = createMemoryFuseFileSystem();
  const result = await convert([{chunks: (async function* () {yield bytes;})()}], {from: "epub", to: "plain"}, {workingFiles: {fs, directory: "/", cacheBytes: 16384}, yield: async () => {}});
  expect(result).toMatchObject({kind: "text", text: `${text.trim()}\n`});
  expect(await readFuseDirectory(fs, "/")).toEqual([]);
});

it("preserves missing image diagnostics while replacing unresolved images with their alternate text", async () => {
  const bytes = await publication(0, '<p><img src="missing.png" alt="missing illustration"/></p>');
  const fs = createMemoryFuseFileSystem();
  const result = await convert([{chunks: (async function* () {yield bytes;})()}], {from: "epub", to: "plain"}, {workingFiles: {fs, directory: "/", cacheBytes: 16384}, yield: async () => {}});
  expect(result.diagnostics).toContainEqual(expect.objectContaining({code: "W_RESOURCE_MISSING", location: "missing.png"}));
  expect(result).toMatchObject({kind: "text", text: "missing illustration\n"});
  expect(await readFuseDirectory(fs, "/")).toEqual([]);
});

it("retires a pending input iterator and backing storage when EPUB reading is cancelled", async () => {
  const fs = createMemoryFuseFileSystem();
  const controller = new AbortController();
  let enter!: () => void;
  const entered = new Promise<void>(resolve => {enter = resolve;});
  let release!: (result: IteratorResult<Uint8Array>) => void;
  const pending = new Promise<IteratorResult<Uint8Array>>(resolve => {release = resolve;});
  let reads = 0, closed = 0;
  const iterator = {
    async next(): Promise<IteratorResult<Uint8Array>> {
      if (reads++ === 0) return {done: false, value: new Uint8Array(32768)};
      enter();
      return pending;
    },
    async return(): Promise<IteratorResult<Uint8Array>> {
      closed++;
      release({done: true, value: undefined});
      return {done: true, value: undefined};
    }
  };
  const result = readDocument({chunks: {[Symbol.asyncIterator]: () => iterator}}, {from: "epub"}, {signal: controller.signal, workingFiles: {fs, directory: "/", cacheBytes: 16384}, yield: async () => {}});
  const settled = result.then(() => undefined, error => error);
  try {
    await entered;
    controller.abort(new Error("cancel EPUB input"));
    expect(await settled).toMatchObject({code: "E_CANCELLED"});
    expect(closed).toBe(1);
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
  } finally {release({done: true, value: undefined}); await settled;}
});

it("preserves EPUB SDK conversion through caller-backed input", async () => {
  const bytes = await publication();
  const fs = createMemoryFuseFileSystem();
  const result = await convert([{chunks: (async function* () {yield bytes;})()}], {from: "epub", to: "plain"}, {workingFiles: {fs, directory: "/", cacheBytes: 16384}, limits: {retainedBytes: 128 * 1024}, yield: async () => {}});
  expect(result).toMatchObject({kind: "text", text: "Streamed book.\n"});
  expect(await readFuseDirectory(fs, "/")).toEqual([]);
});

it("uses the command's injected filesystem for EPUB backing instead of collecting its file input", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/book.epub", await publication(defaultStorageCacheBytes + 16384));
  vi.spyOn(fuse, "readFuseFile").mockRejectedValue(new Error("whole-file reads forbidden"));
  const open = vi.spyOn(fs, "createAnonymous");
  let output = "", errors = "";
  // One archive cache and two XML caches for each of the three XML parts.
  const result = await createPandocCommand({limits: {retainedBytes: 7 * defaultStorageCacheBytes + 64 * 1024}}).execute({
    command: "pandoc", args: ["-f", "epub", "-t", "plain", "/book.epub"], cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: {async write(bytes) {output += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {errors += new TextDecoder().decode(bytes);}}
  });
  expect(errors).toBe("");
  expect(result).toEqual({exitCode: 0});
  expect(output).toBe("Streamed book.\n");
  expect(open).toHaveBeenCalled();
  expect((await readFuseDirectory(fs, "/")).map(({ name, type }) => ({ name: new TextDecoder().decode(name), type }))).toEqual([{name: "book.epub", type: "file"}]);
});

it("owns streamed EPUB bytes before the producer overwrites or retires its window", async () => {
  const bytes = await publication(32768);
  const fs = createMemoryFuseFileSystem();
  let closed = 0;
  const chunks = (async function* () {
    const window = new Uint8Array(997);
    try {
      for (let offset = 0; offset < bytes.length; offset += window.length) {
        const count = Math.min(window.length, bytes.length - offset);
        window.fill(255);
        window.set(bytes.subarray(offset, offset + count));
        yield window.subarray(0, count);
      }
    } finally {window.fill(0); closed++;}
  })();
  const result = await convert([{chunks}], {from: "epub", to: "plain"}, {workingFiles: {fs, directory: "/", cacheBytes: 16384}, yield: async () => {}});
  expect(result).toMatchObject({kind: "text", text: "Streamed book.\n"});
  expect(closed).toBe(1);
  expect(await readFuseDirectory(fs, "/")).toEqual([]);
});

it.each(["unused CRC", "truncated archive"])("rejects %s and removes caller-backed scratch storage", async corruption => {
  let bytes = await publication(32768);
  if (corruption === "truncated archive") bytes = bytes.slice(0, -1);
  else {
    const namePosition = Buffer.from(bytes).indexOf("unused.bin");
    expect(namePosition).toBeGreaterThan(30);
    const extraLength = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint16(namePosition - 2, true);
    bytes[namePosition + "unused.bin".length + extraLength]! ^= 1;
  }
  const fs = createMemoryFuseFileSystem();
  let closed = 0;
  const chunks = (async function* () {try {yield bytes;} finally {closed++;}})();
  await expect(readDocument({chunks}, {from: "epub"}, {workingFiles: {fs, directory: "/", cacheBytes: 16384}, yield: async () => {}}))
    .rejects.toMatchObject({code: "E_PARSE", message: expect.stringContaining(corruption === "unused CRC" ? "CRC32" : "end of central directory")});
  expect(closed).toBe(1);
  expect(await readFuseDirectory(fs, "/")).toEqual([]);
});

it.each(["expandedBytes", "resourceBytes"] as const)("preserves the %s quota for unused spilled EPUB members", async budget => {
  const bytes = await publication(32768);
  const fs = createMemoryFuseFileSystem();
  await expect(readDocument({chunks: (async function* () {yield bytes;})()}, {from: "epub"}, {workingFiles: {fs, directory: "/", cacheBytes: 16384}, limits: {[budget]: 1024}, yield: async () => {}}))
    .rejects.toMatchObject({code: "E_LIMIT"});
  expect(await readFuseDirectory(fs, "/")).toEqual([]);
});

it("uses injected EPUB backing for command file destinations as well as stdout", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/book.epub", await publication(2 * 1024 * 1024));
  const read = vi.spyOn(fuse, "readFuseFile").mockRejectedValue(new Error("whole-file input forbidden"));
  let errors = "";
  const stdout = vi.fn(async () => {});
  // One archive cache and two XML caches for each of the three XML parts.
  const result = await createPandocCommand({limits: {retainedBytes: 7 * defaultStorageCacheBytes + 64 * 1024}}).execute({
    command: "pandoc", args: ["-f", "epub", "-t", "plain", "/book.epub", "-o", "/book.txt"], cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: (async function* () {})(), stdout: {write: stdout},
    stderr: {async write(bytes) {errors += new TextDecoder().decode(bytes);}}
  });
  expect(result).toEqual({exitCode: 0});
  expect(errors).toBe("");
  expect(stdout).not.toHaveBeenCalled();
  expect(read).not.toHaveBeenCalled();
  read.mockRestore();
  expect(new TextDecoder().decode(await readFuseFile(fs, "/book.txt"))).toBe("Streamed book.\n");
  expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(["book.epub", "book.txt"]);
});

it("reads a book with many unused long-named members through the caller-backed directory index", async () => {
  const signal = new AbortController().signal;
  const base = await zip.readZipArchive(await publication(0), zipLimits, signal);
  const limits = {...zipLimits, maxMembers: 200};
  const extra = await Promise.all(Array.from({length: 128}, (_, index) => zip.makeZipEntry(`unused/${"shared-prefix-".repeat(30)}${index}.bin`, Uint8Array.of(index), {modified: new Date("1980-01-01T00:00:00Z"), mode: 0o100644, directory: false, symlink: false, compression: "store"}, limits, signal)));
  const bytes = await zip.writeZipArchive({entries: [...base.entries, ...extra], comment: new Uint8Array()}, limits, signal);
  expect(bytes.length).toBeGreaterThan(64 * 1024);
  const fs = createMemoryFuseFileSystem();
  const open = vi.spyOn(fs, "createAnonymous");
  const read = vi.spyOn(PagedStorage.prototype, "read");
  try {
    const result = await convert([{chunks: (async function* () {for (let offset = 0; offset < bytes.length; offset += 997) yield bytes.subarray(offset, offset + 997);})()}], {from: "epub", to: "plain"}, {workingFiles: {fs, directory: "/", cacheBytes: 16384}, limits: {retainedBytes: 64 * 1024}, yield: async () => {}});
    expect(result).toMatchObject({kind: "text", text: "Streamed book.\n", diagnostics: []});
    expect(open).toHaveBeenCalled();
    expect(Math.max(...read.mock.calls.map(([, length]) => length))).toBeLessThanOrEqual(4096);
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
  } finally {read.mockRestore();}
});

it("avoids a complete XML source copy for an SDK-backed chapter containing many small comments", async () => {
  const content = `<!--${"x".repeat(4096)}-->`.repeat(128) + "<p>é😀 &amp; preserved.</p>";
  const bytes = await publication(0, content);
  const fs = createMemoryFuseFileSystem();
  const read = vi.spyOn(PagedStorage.prototype, "read");
  try {
    const result = await convert([{chunks: (async function* () {for (let offset = 0; offset < bytes.length; offset += 997) yield bytes.subarray(offset, offset + 997);})()}], {from: "epub", to: "plain"}, {workingFiles: {fs, directory: "/", cacheBytes: 16384}, limits: {retainedBytes: 128 * 1024}, yield: async () => {}});
    expect(result).toMatchObject({kind: "text", text: "é😀 & preserved.\n", diagnostics: []});
    expect(Math.max(...read.mock.calls.map(([, length]) => length))).toBeLessThanOrEqual(4096);
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
  } finally {read.mockRestore();}
});

it.each(["async", "sync"].flatMap(kind => [false, true].map(cleanupFails => ({kind, cleanupFails}))))
("closes the EPUB $kind iterator when its factory cancels, cleanupFails=$cleanupFails", async ({kind, cleanupFails}) => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const next = vi.fn(() => ({done: false as const, value: new Uint8Array(32768)}));
  const close = vi.fn(() => {if (cleanupFails) throw new Error("Cleanup failed"); return {done: true as const, value: undefined};});
  const chunks = kind === "async" ? {[Symbol.asyncIterator]() {controller.abort(); return {next: async () => next(), return: async () => close()};}}
    : {[Symbol.iterator]() {controller.abort(); return {next, return: close};}};
  await expect(readDocument({chunks}, {from: "epub"}, {signal: controller.signal, workingFiles: {fs, directory: "/", cacheBytes: 16384}})).rejects.toMatchObject({code: "E_CANCELLED"});
  expect(next).not.toHaveBeenCalled(); expect(close).toHaveBeenCalledOnce();
  expect(await readFuseDirectory(fs, "/")).toEqual([]);
});


it.each([4097, 262145])("validates a %i-byte EPUB mimetype without decoding the complete member", async size => {
  const bytes = await publication(0, "<p>Book.</p>", encoder.encode("application/epub+zip" + "x".repeat(size - 20)));
  const fs = createMemoryFuseFileSystem();
  const decode = TextDecoder.prototype.decode;
  const spy = vi.spyOn(TextDecoder.prototype, "decode").mockImplementation(function (this: TextDecoder, input, options) {
    if (input && input.byteLength > 4096) throw new Error("Whole member decoding forbidden");
    return decode.call(this, input, options);
  });
  try {
    await expect(readDocument({chunks: (async function* () {for (let offset = 0; offset < bytes.length; offset += 997) yield bytes.subarray(offset, offset + 997);})()}, {from: "epub"}, {
      workingFiles: {fs, directory: "/", cacheBytes: 16384}, yield: async () => {}
    })).rejects.toMatchObject({code: "E_PARSE", message: "Invalid or missing EPUB mimetype", location: "mimetype"});
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
  } finally {spy.mockRestore();}
});

it.each(["application/epub+zip", "\ufeffapplication/epub+zip", "application/epub+zip\n", "", "application/epub+zi", "application/epub+zip\ufffd"])
("preserves buffered and caller-backed EPUB mimetype validation for %j", async mimetype => {
  const bytes = await publication(0, "<p>Book.</p>", encoder.encode(mimetype)), fs = createMemoryFuseFileSystem();
  const expected = await convert([{bytes}], {from: "epub", to: "plain"}, {}).catch(error => error);
  const actual = await convert([{chunks: (async function* () {for (const byte of bytes) yield Uint8Array.of(byte);})()}], {from: "epub", to: "plain"}, {workingFiles: {fs, directory: "/", cacheBytes: 16384}, yield: async () => {}}).catch(error => error);
  if (expected instanceof Error) expect(actual).toMatchObject({message: expected.message, code: (expected as Error & {code: string}).code});
  else expect(actual).toEqual(expected);
  expect(await readFuseDirectory(fs, "/")).toEqual([]);
});

it("preserves the retained-byte quota before rejecting an oversized EPUB mimetype", async () => {
  const bytes = await publication(0, "", new Uint8Array(262145).fill(65)), fs = createMemoryFuseFileSystem();
  await expect(readDocument({chunks: (async function* () {yield bytes;})()}, {from: "epub"}, {
    workingFiles: {fs, directory: "/", cacheBytes: 16384}, limits: {retainedBytes: 32768}, yield: async () => {}
  })).rejects.toMatchObject({code: "E_LIMIT", message: expect.stringContaining("retainedBytes")});
  expect(await readFuseDirectory(fs, "/")).toEqual([]);
});


it.each([8, 96].flatMap(count => ["valid", "cycle", "missing", "depth"].map(mode => ({count, mode}))))
("keeps $count-item EPUB fallback membership in caller storage: $mode", async ({count, mode}) => {
  const manifest = Array.from({length: count}, (_, index) => `<item id="fallback-id-${index}" href="unused-${index}.bin" media-type="application/octet-stream" fallback="${index + 1 < count ? `fallback-id-${index + 1}` : mode === "cycle" ? "fallback-id-0" : mode === "missing" ? "absent" : "chapter"}"/>`).join("");
  const bytes = await publication(32768, "<p>Book.</p>", encoder.encode("application/epub+zip"), manifest);
  const limits = mode === "depth" ? {depth: count - 1} : {};
  const expected = await convert([{bytes}], {from: "epub", to: "plain"}, {limits}).catch(error => error);
  const fs = createMemoryFuseFileSystem(), original = Set.prototype.add;
  const membership = vi.spyOn(Set.prototype, "add").mockImplementation(function(this: Set<unknown>, value: unknown) {
    if (typeof value === "string" && value.startsWith("fallback-id-")) throw new Error("Resident fallback membership forbidden");
    return original.call(this, value);
  });
  try {
    const actual = await convert([{chunks: (async function* () {for (let offset = 0; offset < bytes.length; offset += 997) yield bytes.subarray(offset, offset + 997);})()}], {from: "epub", to: "plain"}, {
      limits, workingFiles: {fs, directory: "/", cacheBytes: 16384}, yield: async () => {}
    }).catch(error => error);
    if (expected instanceof Error) expect(actual).toMatchObject({code: (expected as Error & {code: string}).code, message: expected.message});
    else expect(actual).toEqual(expected);
  } finally {membership.mockRestore();}
  expect(await readFuseDirectory(fs, "/")).toEqual([]);
});

it.each(["cancel", "storage"])("cleans EPUB fallback backing after %s failure", async mode => {
  const manifest = '<item id="fallback-id-0" href="unused.bin" media-type="application/octet-stream" fallback="chapter"/>';
  const bytes = await publication(32768, "<p>Book.</p>", encoder.encode("application/epub+zip"), manifest);
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), original = PagedStorage.prototype.write;
  let marks = 0;
  const write = vi.spyOn(PagedStorage.prototype, "write").mockImplementation(async function(this: PagedStorage, position, bytes) {
    if (bytes.length === 8) {
      marks++;
      if (mode === "cancel") controller.abort(); else throw new Error("Fallback storage failed");
    }
    return original.call(this, position, bytes);
  });
  try {
    await expect(readDocument({chunks: (async function* () {yield bytes;})()}, {from: "epub"}, {
      signal: controller.signal, workingFiles: {fs, directory: "/", cacheBytes: 16384}, yield: async () => {}
    })).rejects.toMatchObject({code: mode === "cancel" ? "E_CANCELLED" : "E_IO"});
    expect(marks).toBe(1);
  } finally {write.mockRestore();}
  expect(await readFuseDirectory(fs, "/")).toEqual([]);
});

it.each([8, 96])("backs %i EPUB anchor and note identities without resident membership sets", async count => {
  const content = Array.from({length: count}, (_, i) => `<p id="anchor-${i}"><a href="#note-${i}" epub:type="noteref">ref</a></p><aside id="note-${i}" epub:type="footnote"><p>Note ${i}</p></aside>`).join("");
  const bytes = await publication(32768, `<section xmlns:epub="http://www.idpf.org/2007/ops">${content}</section>`);
  const expected = await readDocument({bytes}, {from: "epub"}, {yield: async () => {}});
  const fs = createMemoryFuseFileSystem();
  const original = Set.prototype.add;
  const add = vi.spyOn(Set.prototype, "add").mockImplementation(function(this: Set<unknown>, key: unknown) {
    if (typeof key === "string" && (key.startsWith("chapter.xhtml#anchor-") || key.startsWith("chapter.xhtml#note-"))) throw new Error("Resident EPUB identity set");
    return original.call(this, key);
  });
  try {
    expect(await readDocument({chunks: [bytes]}, {from: "epub"}, {workingFiles: {fs, directory: "/", cacheBytes: 16384}, yield: async () => {}})).toEqual(expected);
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
  } finally {add.mockRestore();}
});

it.each([
  '<p id="same">First</p><p id="same">Duplicate</p>',
  '<p><a href="#missing">link</a></p>',
  '<p><a epub:type="noteref" href="#missing">note</a></p>',
  '<aside epub:type="footnote" id="loop"><a epub:type="noteref" href="#loop">loop</a></aside>',
  '<p><a epub:type="noteref" href="#a">first</a><a epub:type="noteref" href="#a">repeated</a></p><aside epub:type="footnote" id="a"><p>A<a epub:type="noteref" href="#b">nested</a></p></aside><aside epub:type="footnote" id="b"><p>B</p></aside>'
])("preserves backed EPUB identity diagnostics and nested note semantics for %s", async content => {
  const bytes = await publication(0, `<section xmlns:epub="http://www.idpf.org/2007/ops">${content}</section>`);
  const outcome = async (workingFiles?: import("./types.js").WorkingStorageOptions) => {
    try {return await convert([{bytes}], {from: "epub", to: "plain"}, {...(workingFiles ? {workingFiles} : {}), yield: async () => {}});}
    catch (error) {const e = error as Error & {code: string; location: string}; return {code: e.code, message: e.message, location: e.location};}
  };
  const expected = await outcome(), fs = createMemoryFuseFileSystem();
  expect(await outcome({fs, directory: "/", cacheBytes: 16384})).toEqual(expected);
  expect(await readFuseDirectory(fs, "/")).toEqual([]);
});

it.each(["cancel", "storage"])("cleans up when EPUB identity insertion encounters %s failure", async mode => {
  const bytes = await publication(32768, '<p id="anchor">text</p>');
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const original = PagedStorage.prototype.append;
  let attempts = 0;
  const append = vi.spyOn(PagedStorage.prototype, "append").mockImplementation(async function(this: PagedStorage, bytes: Uint8Array) {
    // BackedTextSet records have a 40-byte membership/insertion header.
    if (bytes.length === 40) {
      attempts++;
      if (mode === "cancel") controller.abort();
      else throw new Error("Identity backing failed");
    }
    return original.call(this, bytes);
  });
  try {
    await expect(readDocument({chunks: [bytes]}, {from: "epub"}, {signal: controller.signal, workingFiles: {fs, directory: "/", cacheBytes: 16384}, yield: async () => {}})).rejects.toMatchObject({code: mode === "cancel" ? "E_CANCELLED" : "E_IO"});
    expect(attempts).toBe(1);
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
  } finally {append.mockRestore();}
});

it("visits new note-document dependencies discovered at the tail of the backed reference queue", async () => {
  const xhtml = (body: string) => encoder.encode(`<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Notes</title></head><body>${body}</body></html>`);
  const bytes = await publication(32768, '<p xmlns:epub="http://www.idpf.org/2007/ops"><a epub:type="noteref" href="notes-a.xhtml#a">first</a></p>', undefined,
    '<item id="notes-a" href="notes-a.xhtml" media-type="application/xhtml+xml"/><item id="notes-b" href="notes-b.xhtml" media-type="application/xhtml+xml"/>', {
      "notes-a.xhtml": xhtml('<aside epub:type="footnote" id="a"><p>A<a epub:type="noteref" href="notes-b.xhtml#b">second</a></p></aside>'),
      "notes-b.xhtml": xhtml('<aside epub:type="footnote" id="b"><p>Final note</p></aside>')
    });
  const expected = await readDocument({bytes}, {from: "epub"}, {yield: async () => {}});
  const fs = createMemoryFuseFileSystem();
  expect(await readDocument({chunks: [bytes]}, {from: "epub"}, {workingFiles: {fs, directory: "/", cacheBytes: 16384}, yield: async () => {}})).toEqual(expected);
  expect(JSON.stringify(expected.blocks)).toContain("Final");
  expect(await readFuseDirectory(fs, "/")).toEqual([]);
});

it.each([8, 96])("backs %i EPUB manifest records and both identity indexes", async count => {
  const manifest = Array.from({length: count}, (_, index) => `<item id="stored-manifest-${index}" href="extra-${index}.bin" media-type="application/octet-stream"/>`).join("");
  const bytes = await publication(32768, "<p>Stored manifest.</p>", undefined, manifest);
  const expected = await readDocument({bytes}, {from: "epub"}, {yield: async () => {}});
  const fs = createMemoryFuseFileSystem(), original = Map.prototype.set;
  const set = vi.spyOn(Map.prototype, "set").mockImplementation(function(this: Map<unknown, unknown>, key: unknown, value: unknown) {
    if (value && typeof value === "object" && "id" in value && typeof value.id === "string" && value.id.startsWith("stored-manifest-")) throw new Error("Resident manifest record forbidden");
    return original.call(this, key, value);
  });
  try {
    expect(await readDocument({chunks: [bytes]}, {from: "epub"}, {workingFiles: {fs, directory: "/", cacheBytes: 16384}, yield: async () => {}})).toEqual(expected);
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
  } finally {set.mockRestore();}
});

it("preserves manifest IDs longer than the ZIP index's default key limit", async () => {
  const id = "long-id-" + "x".repeat(65536);
  const bytes = await publication(0, "<p>Wide identity.</p>", undefined, `<item id="${id}" href="unused.bin" media-type="application/octet-stream"/>`);
  const expected = await readDocument({bytes}, {from: "epub"}, {yield: async () => {}});
  const fs = createMemoryFuseFileSystem();
  expect(await readDocument({chunks: [bytes]}, {from: "epub"}, {workingFiles: {fs, directory: "/", cacheBytes: 16384}, yield: async () => {}})).toEqual(expected);
  expect(await readFuseDirectory(fs, "/")).toEqual([]);
});

it.each(["cancel", "storage"])("cleans up when EPUB manifest admission encounters %s failure", async mode => {
  const bytes = await publication(32768);
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const original = PagedStorage.prototype.append;
  let attempts = 0;
  const append = vi.spyOn(PagedStorage.prototype, "append").mockImplementation(async function(this: PagedStorage, bytes: Uint8Array) {
    if (bytes.length === 160) {
      attempts++;
      if (mode === "cancel") controller.abort();
      else throw new Error("Manifest backing failed");
    }
    return original.call(this, bytes);
  });
  try {
    await expect(readDocument({chunks: [bytes]}, {from: "epub"}, {signal: controller.signal, workingFiles: {fs, directory: "/", cacheBytes: 16384}, yield: async () => {}})).rejects.toMatchObject({code: mode === "cancel" ? "E_CANCELLED" : "E_IO"});
    expect(attempts).toBe(1);
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
  } finally {append.mockRestore();}
});

it.each([
  '<item id="chapter" href="other.xhtml" media-type="application/xhtml+xml"/>',
  '<item id="other" href="chapter.xhtml" media-type="application/xhtml+xml"/>',
  '<item id="other" href="chapter.xhtml#fragment" media-type="application/xhtml+xml"/>',
  '<item id="nav-a" href="nav-a.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="nav-b" href="nav-b.xhtml" media-type="application/xhtml+xml" properties="nav"/>',
  '<item id="cover-a" href="a.png" media-type="image/png" properties="cover-image"/><item id="cover-b" href="b.png" media-type="image/png" properties="cover-image"/>'
])("preserves manifest admission and ambiguity diagnostics for %s", async manifest => {
  const bytes = await publication(0, "<p>Book.</p>", undefined, manifest);
  const error = await readDocument({bytes}, {from: "epub"}, {yield: async () => {}}).catch(error => error) as Error & {code: string; location: string};
  expect(error).toBeInstanceOf(Error);
  const fs = createMemoryFuseFileSystem();
  await expect(readDocument({chunks: [bytes]}, {from: "epub"}, {workingFiles: {fs, directory: "/", cacheBytes: 16384}, yield: async () => {}})).rejects.toMatchObject({code: error.code, message: error.message, location: error.location});
  expect(await readFuseDirectory(fs, "/")).toEqual([]);
});

it.each([96, 512])("does not retain %i manifest XML nodes while parsing the package document", async count => {
  const manifest = Array.from({length: count}, (_, i) => `<item id="xml-item-${i}" href="part-${i}.bin" media-type="application/octet-stream"/>`).join("\n  ");
  const bytes = await publication(32768, "<p>Manifest XML.</p>", undefined, manifest);
  const expected = await readDocument({bytes}, {from: "epub"}, {yield: async () => {}});
  const original = Array.prototype.push;
  let violation: Error | undefined;
  Array.prototype.push = function(this: unknown[], ...items: unknown[]) {
    if (this.length >= 64 && items.some(item => item && typeof item === "object" && "name" in item && item.name === "item" && "children" in item)) {violation = new Error("Resident manifest XML forbidden"); throw violation;}
    return original.apply(this, items);
  };
  const fs = createMemoryFuseFileSystem();
  try {
    expect(await readDocument({chunks: [bytes]}, {from: "epub"}, {workingFiles: {fs, directory: "/", cacheBytes: 16384}, yield: async () => {}}).catch(error => {throw violation ?? error;})).toEqual(expected);
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
  } finally {Array.prototype.push = original;}
});


it.each([
  ["direct table rows", '<table><tr><th scope="row">Label</th><td>Value</td></tr></table>'],
  ["table alignment enums", '<table><tbody><tr><th scope="row">Label</th><td>Value</td></tr></tbody></table>'],
  ["ordered list enums", '<ol start="3"><li>Label</li><li>Value</li></ol>']
])("serializes retained EPUB %s through the public JSON output route", async (_name, content) => {
  const bytes = await publication(0, content), fs = createMemoryFuseFileSystem();
  let output = "";
  await convertToOutput([{chunks: [bytes]}], {from: "epub", to: "json"}, {
    yield: async () => {}, workingFiles: {fs, directory: "/", cacheBytes: 16384},
    output: {write: async bytes => {output += new TextDecoder().decode(bytes);}, close: async () => {}, abort: async () => {}}
  });
  expect(output).toContain('"Label"');
  expect(output).toContain('"Value"');
  const roundtrip = await convert([{bytes: encoder.encode(output)}], {from: "json", to: "plain"}, {yield: async () => {}});
  expect(roundtrip).toMatchObject({kind: "text", text: expect.stringContaining("Label")});
  expect(await readFuseDirectory(fs, "/")).toEqual([]);
});

it("preserves direction scopes and overrides through public retained EPUB JSON output", async () => {
  const content = '<ol dir="rtl" reversed=""><li id="item" dir="ltr">First</li><li><bdo dir="rtl">Second</bdo><bdi>Auto</bdi></li></ol>';
  const bytes = await publication(0, content), fs = createMemoryFuseFileSystem();
  let output = "";
  await convertToOutput([{chunks: [bytes]}], {from: "epub", to: "json"}, {
    yield: async () => {}, workingFiles: {fs, directory: "/", cacheBytes: 16384},
    output: {write: async bytes => {output += new TextDecoder().decode(bytes);}, close: async () => {}, abort: async () => {}}
  });
  const document = await readDocument({bytes: encoder.encode(output)}, {from: "json"}, {yield: async () => {}});
  const chapter = document.blocks[0];
  if (chapter?.t !== "Div") throw new Error("Expected EPUB chapter");
  const list = chapter.c[1][0];
  expect(list).toMatchObject({t: "Div", c: [["", [], [["dir", "rtl"]]], [
    {t: "OrderedList", c: [[2, "DefaultStyle", "DefaultDelim"], [[{t: "Div", c: [["", [], [["dir", "ltr"]]], expect.any(Array)]}]]]},
    {t: "OrderedList", c: [[1, "DefaultStyle", "DefaultDelim"], [[{t: "Plain", c: [
      {t: "Span", c: [["", [], [["dir", "rtl"], ["style", "unicode-bidi:isolate-override"]]], [{t: "Str", c: "Second"}]]},
      {t: "Span", c: [["", [], [["dir", "auto"]]], [{t: "Str", c: "Auto"}]]}
    ]}]]]}
  ]]});
  expect(output.match(/chapter.xhtml#item/g)).toHaveLength(1);
  expect(await readFuseDirectory(fs, "/")).toEqual([]);
});

it("preserves BDO and CSS direction through public retained EPUB HTML output", async () => {
  const bytes = await publication(0, '<p><bdo dir="rtl">Override</bdo><span style="direction:rtl;direction:ltr;unicode-bidi:isolate">Isolate</span></p>'), fs = createMemoryFuseFileSystem();
  let output = "";
  await convertToOutput([{chunks: [bytes]}], {from: "epub", to: "html"}, {
    yield: async () => {}, workingFiles: {fs, directory: "/", cacheBytes: 16384},
    output: {write: async bytes => {output += new TextDecoder().decode(bytes);}, close: async () => {}, abort: async () => {}}
  });
  expect(output).toContain('<span dir="rtl" style="unicode-bidi:isolate-override">Override</span>');
  expect(output).toContain('style="direction:rtl;direction:ltr;unicode-bidi:isolate"');
  expect(await readFuseDirectory(fs, "/")).toEqual([]);
});

it("retains body section and arbitrary rich header cells through public EPUB HTML output", async () => {
  const content = '<table><tbody id="section"><tr><th>Section</th><th>Heading</th></tr><tr><th><pre>Header code</pre></th><td>Regular</td></tr><tr><td scope="row">Data</td><th role="cell"><pre>Other header</pre></th></tr></tbody></table>';
  const bytes = await publication(0, content), fs = createMemoryFuseFileSystem();
  let output = "";
  await convertToOutput([{chunks: [bytes]}], {from: "epub", to: "html"}, {
    yield: async () => {}, workingFiles: {fs, directory: "/", cacheBytes: 16384},
    output: {write: async bytes => {output += new TextDecoder().decode(bytes);}, close: async () => {}, abort: async () => {}}
  });
  expect(output).not.toContain("<thead");
  expect(output.match(/<th(?:>| )/g)).toHaveLength(4);
  expect(output.match(/<td(?:>| )/g)).toHaveLength(2);
  expect(output).toContain('<th role="cell" scope="col"><pre>');
  expect(output).toContain('<td>Data');
  expect(output.match(/id="chapter.xhtml#section"/g)).toHaveLength(1);
  expect(await readFuseDirectory(fs, "/")).toEqual([]);
});

it("omits empty EPUB table rows while preserving group-bounded spans and every row anchor", async () => {
  const content = '<table><tfoot><tr id="tail"></tr></tfoot><thead><tr><th rowspan="99">Top</th><th>Heading</th></tr><tr id="head-empty"></tr></thead><tbody><tr><th rowspan="0">Label</th><td>First</td></tr><tr id="body-empty"></tr><tr><td>Second</td></tr></tbody></table>';
  const bytes = await publication(0, content), fs = createMemoryFuseFileSystem();
  let output = "";
  await convertToOutput([{chunks: [bytes]}], {from: "epub", to: "json"}, {
    yield: async () => {}, workingFiles: {fs, directory: "/", cacheBytes: 16384},
    output: {write: async bytes => {output += new TextDecoder().decode(bytes);}, close: async () => {}, abort: async () => {}}
  });
  const document = await readDocument({bytes: encoder.encode(output)}, {from: "json"}, {yield: async () => {}});
  const chapter = document.blocks[0];
  if (chapter?.t !== "Div" || chapter.c[1][0]?.t !== "Table") throw new Error("Expected EPUB table");
  const table = chapter.c[1][0];
  expect(table.c[3][1]).toHaveLength(1);
  expect(table.c[3][1][0]?.[1][0]?.[2]).toBe(1);
  expect(table.c[4][0]?.[3]).toHaveLength(2);
  expect(table.c[4][0]?.[3][0]?.[1][0]?.[2]).toBe(2);
  expect(table.c[5][1]).toHaveLength(0);
  for (const id of ["head-empty", "body-empty", "tail"]) expect(output.split(`chapter.xhtml#${id}`).length - 1).toBe(1);
  expect(await readFuseDirectory(fs, "/")).toEqual([]);
});

it.each([
  ['<ol><li>One</li><li value="5">Five</li><li>Six</li></ol>', [[1, 1], [5, 2]]],
  ['<ol reversed=""><li>Three</li><li>Two</li><li>One</li></ol>', [[3, 1], [2, 1], [1, 1]]],
  ['<ol reversed="" start="8"><li>Eight</li><li>Seven</li><li>Six</li></ol>', [[8, 1], [7, 1], [6, 1]]],
  ['<ol reversed="" start="0"><li>Zero</li><li value="-2">Negative</li><li>Lower</li></ol>', [[0, 1], [-2, 1], [-3, 1]]]
] as const)("preserves numbering through retained EPUB output: %s", async (content, expected) => {
  const bytes = await publication(0, content), fs = createMemoryFuseFileSystem();
  let output = "";
  await convertToOutput([{chunks: [bytes]}], {from: "epub", to: "json"}, {
    yield: async () => {}, workingFiles: {fs, directory: "/", cacheBytes: 16384},
    output: {write: async bytes => {output += new TextDecoder().decode(bytes);}, close: async () => {}, abort: async () => {}}
  });
  const document = await readDocument({bytes: encoder.encode(output)}, {from: "json"}, {yield: async () => {}});
  const lists = document.blocks.flatMap(block => block.t === "Div" ? block.c[1] : [block]);
  expect(lists.map(block => block.t === "OrderedList" ? [block.c[0][0], block.c[1].length] : block.t)).toEqual(expected);
  expect(await readFuseDirectory(fs, "/")).toEqual([]);
});

vi.mock("@poe-code/safe-fs/core", async importOriginal => ({ ...await importOriginal<typeof fuse>() }));
