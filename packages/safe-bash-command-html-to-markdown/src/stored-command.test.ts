import { readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test, { afterEach, beforeEach, mock } from "node:test";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { convert } from "./fixtures.js";

// Keep fault-injection fixtures small without exposing command cache tuning.
// Capacity inheritance is checked independently in cache-defaults.test.ts.
beforeEach(() => {
  const allocate = PagedStorage.prototype.allocate;
  mock.method(PagedStorage.prototype, "allocate", function (this: PagedStorage, length: number) {
    Reflect.set(this, "maxPages", 1);
    return allocate.call(this, length);
  });
});
afterEach(() => mock.restoreAll());

test("command stores large text in the injected filesystem and writes bounded output", async () => {
  const fs = createMemoryFuseFileSystem(), core = fs, release = core.release.bind(core), write = core.write!.bind(core);
  let opened = 0, closed = 0, writeSize = 0, outputSize = 0, calls = 0;
  const create = core.createAnonymous!.bind(core);
  core.createAnonymous = async (...args) => { opened++; return create(...args); };
  core.write = async (...args) => { writeSize = Math.max(writeSize, args[3].length); return write(...args); };
  core.release = async (...args) => { closed++; return release(...args); };
  const chunk = new TextEncoder().encode("x".repeat(4096));
  const source = { async *[Symbol.asyncIterator]() {
    yield new TextEncoder().encode("<p>");
    for (let index = 0; index < 32; index++) yield chunk;
    yield new TextEncoder().encode("</p>");
  } };
  const result = await convert(source, {}, { fs: core, stdout: { async write(bytes) {
    calls++; outputSize += bytes.length; assert.ok(bytes.length <= 8192);
    for (const byte of bytes) assert.ok(byte === 120 || byte === 10);
    await Promise.resolve();
  } } });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(outputSize, 131073); assert.ok(calls > 1);
  assert.ok(opened > 0, "command must spill instead of retaining the whole document");
  assert.equal(closed, opened); assert.ok(writeSize <= 16384);
  assert.deepEqual(await readFuseDirectory(fs, "/"), []);
});

for (const outcome of ["failure", "abort"] as const) test(`spilling ${outcome} preserves the primary reason and releases backing`, async () => {
  const fs = createMemoryFuseFileSystem(), core = fs, release = core.release.bind(core), controller = new AbortController();
  const reason = new Error("backing interrupted");
  let closed = 0, observed: unknown;
  core.write = async () => { if (outcome === "abort") controller.abort(reason); throw reason; };
  core.release = async (...args) => { closed++; return release(...args); };
  const chunk = new TextEncoder().encode("x".repeat(4096));
  const source = { async *[Symbol.asyncIterator]() { for (let index = 0; index < 32; index++) yield chunk; } };
  const invocation = convert(source, {}, { fs: core, signal: controller.signal, onInternalError(error) { observed = error; } });
  if (outcome === "abort") await assert.rejects(invocation, error => error === reason);
  else {
    const result = await invocation;
    assert.equal(result.exitCode, 1); assert.equal(result.stdout, ""); assert.equal(observed, reason);
  }
  assert.equal(closed, 1); assert.deepEqual(await readFuseDirectory(fs, "/"), []);
});

test("command spills an unfinished attribute before reading its closing bytes", async () => {
  const fs = createMemoryFuseFileSystem(), core = fs;
  let opened = 0;
  const create = core.createAnonymous!.bind(core);
  core.createAnonymous = async (...args) => { opened++; return create(...args); };
  const chunk = new TextEncoder().encode("x".repeat(4096));
  const source = { async *[Symbol.asyncIterator]() {
    yield new TextEncoder().encode('<p title="');
    for (let index = 0; index < 64; index++) yield chunk;
    assert.ok(opened > 0, "unfinished attributes must already be in caller backing");
    yield new TextEncoder().encode('">ok</p>');
  } };
  const result = await convert(source, {}, { fs: core });
  assert.equal(result.exitCode, 0, result.stderr); assert.equal(result.stdout, "ok\n");
  assert.deepEqual(await readFuseDirectory(fs, "/"), []);
});

for (const outcome of ["failure", "abort"] as const) test(`renderer continuation spill ${outcome} cleans up and preserves the primary reason`, async () => {
  const fs = createMemoryFuseFileSystem(), core = fs, release = core.release.bind(core), write = core.write!.bind(core), controller = new AbortController();
  const reason = new Error("render backing interrupted");
  let parsed = false, closed = 0, observed: unknown;
  core.write = async (...args) => {
    if (parsed) { if (outcome === "abort") controller.abort(reason); throw reason; }
    return write(...args);
  };
  core.release = async (...args) => { closed++; return release(...args); };
  const encoder = new TextEncoder(), opening = encoder.encode("<div>"), closing = encoder.encode("</div>");
  const source = { async *[Symbol.asyncIterator]() {
    for (let index = 0; index < 256; index++) yield opening;
    yield encoder.encode("ok");
    for (let index = 0; index < 256; index++) yield closing;
    parsed = true;
  } };
  const invocation = convert(source, {}, { fs: core, signal: controller.signal, onInternalError(error) { observed = error; } });
  if (outcome === "abort") await assert.rejects(invocation, error => error === reason);
  else {
    const result = await invocation;
    assert.equal(result.exitCode, 1); assert.equal(result.stdout, ""); assert.equal(observed, reason);
  }
  assert.equal(parsed, true); assert.equal(closed, 1); assert.deepEqual(await readFuseDirectory(fs, "/"), []);
});

for (const [name, prefix, repeated, suffix] of [
  ["path", "https://example.test/", "x", ""],
  ["credentials", "https://", "x", "@example.test/"],
  ["ASCII hostname", "https://", "a", "/"],
  ["Unicode hostname", "https://", "é", "/"],
  ["punycode hostname in a Unicode domain", "https://xn--9ca", "a", ".é/"],
  ["percent-encoded ASCII hostname", "https://", "%61", "/"],
  ["zero-padded port", "https://example.test:", "0", "80/"],
] as const) test(`large URL ${name} never enters native parsing as a whole payload`, async t => {
  const NativeURL = globalThis.URL;
  let nativeMaximum = 0, outputBytes = 0;
  globalThis.URL = class extends NativeURL {
    constructor(input: string | URL, base?: string | URL) {
      // The loader also uses URL for lazy file imports; measure document URLs.
      if (!String(input).startsWith("file:")) nativeMaximum = Math.max(nativeMaximum, String(input).length);
      super(input, base);
    }
  };
  t.after(() => { globalThis.URL = NativeURL; });
  const encoder = new TextEncoder(), chunk = encoder.encode(repeated.repeat(2048));
  const source = { async *[Symbol.asyncIterator]() {
    yield encoder.encode(`<a href="${prefix}`);
    for (let index = 0; index < 8; index++) yield chunk;
    yield encoder.encode(`${suffix}">x</a>`);
  } };
  const result = await convert(source, {}, { stdout: { async write(bytes) { outputBytes += bytes.length; assert.ok(bytes.length <= 8192); } } });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(outputBytes, 8 + encoder.encode(prefix).length + encoder.encode(repeated).length * 16384 + encoder.encode(suffix).length);
  assert.ok(nativeMaximum <= 128, `native URL parser retained ${nativeMaximum} characters`);
});

for (const label of ["é", "xn--bcher-kva"]) test(`many ${label} hostname labels do not form one native payload`, async t => {
  const NativeURL = globalThis.URL;
  let maximum = 0, bytes = 0;
  globalThis.URL = class extends NativeURL {
    constructor(input: string | URL, base?: string | URL) { maximum = Math.max(maximum, String(input).length); super(input, base); }
  };
  t.after(() => { globalThis.URL = NativeURL; });
  const encoder = new TextEncoder(), chunk = encoder.encode((label + ".").repeat(64));
  const source = { async *[Symbol.asyncIterator]() {
    yield encoder.encode('<a href="https://');
    for (let index = 0; index < 8; index++) yield chunk;
    yield encoder.encode('example/">x</a>');
  } };
  const result = await convert(source, {}, { stdout: { async write(value) { bytes += value.length; } } });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(bytes, 8 + 8 + chunk.length * 8 + 8);
  assert.ok(maximum <= 128, `native parser retained ${maximum} characters`);
});
