import { mkdirFusePath, readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import type { CommandContext } from "safe-bash-contracts/command";
import { htmlq } from "./command.js";
import { defaultStorageCacheBytes, PagedStorage, PagedStorageCache } from "@poe-code/safe-fs/storage";

// Inject the shared storage's supported two-page budget without adding a command option.
function smallCache(t: TestContext): void {
  const cache = new PagedStorageCache(2), append = PagedStorage.prototype.append;
  t.mock.method(PagedStorage.prototype, "append", function (this: PagedStorage, ...args: Parameters<typeof append>) {
    Reflect.set(this, "cache", cache);
    return append.apply(this, args);
  });
  t.after(() => assert.equal(cache.residentBytes, 0));
}

test("command projection stores its DOM in caller storage and retires backing files", async t => {
  smallCache(t);
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  let opens = 0, outputBytes = 0, active = 0, peak = 0;
  const core = fs;
  const guarded = { ...core,
    async createAnonymous(...args: Parameters<NonNullable<typeof core.createAnonymous>>) {
      opens++; return core.createAnonymous!(...args);
    }
  };
  const context = {
    command: "htmlq", args: [], fs: guarded, cwd: "/scratch", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {
      const chunk = new TextEncoder().encode(`<p>${"x".repeat(4096)}<b>removed</b></p>`);
      for (let i = 0; i < 80; i++) yield chunk;
    })(),
    stdout: { async write(bytes: Uint8Array) {
      active += bytes.byteLength; peak = Math.max(peak, active);
      await new Promise<void>(resolve => setImmediate(resolve));
      for (const byte of bytes) assert.ok(byte === 120 || byte === 10);
      outputBytes += bytes.byteLength; active -= bytes.byteLength;
    } },
    stderr: { async write() { assert.fail("Unexpected diagnostic"); } }
  } as unknown as CommandContext;
  assert.equal((await htmlq(context, { selector: "p", text: true, removeNodes: ["b"] })).exitCode, 0);
  assert.equal(outputBytes, 80 * 4097);
  assert.ok(opens > 0, "The command must spill its document through the injected filesystem");
  assert.ok(peak <= 16384); assert.equal(active, 0);
  assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
});

for (const during of ["spill", "sink", "abort"] as const) {
  test(`stored command preserves ${during} failure and closes its retained descriptor`, async t => {
    smallCache(t);
    const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
    const controller = new AbortController(), primary = new Error(during), cleanup = new Error("close");
    let closed = 0, returned = 0;
    const core = fs;
    const guarded = { ...core,
      async write(...args: Parameters<NonNullable<typeof core.write>>) {
        if (during === "abort") controller.abort(primary);
        if (during !== "sink") throw primary;
        return core.write!(...args);
      },
      async release(...args: Parameters<typeof core.release>) {
        closed++; await core.release(...args); if (during !== "abort") throw cleanup;
      }
    };
    const context = {
      command: "htmlq", args: [], fs: guarded, cwd: "/scratch", env: {}, signal: controller.signal,
      stdin: (async function* () {
        try {
          const bytes = new TextEncoder().encode(`<p>${"x".repeat(4096)}</p>`);
          for (let i = 0; i < 80; i++) yield bytes;
        } finally { returned++; }
      })(),
      stdout: { async write() { throw primary; } }, stderr: { async write() { assert.fail("Unexpected diagnostic"); } }
    } as unknown as CommandContext;
    const leaves = (error: unknown): unknown[] => error instanceof AggregateError ? error.errors.flatMap(leaves) : [error];
    await assert.rejects(htmlq(context, { selector: "p", text: true }), error => {
      assert.deepEqual(leaves(error), during === "abort" ? [primary] : [primary, cleanup]); return true;
    });
    assert.equal(closed, 1); assert.equal(returned, 1);
    assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
  });
}

test("base detection and href rewriting keep large values out of native URL", async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  const original = globalThis.URL;
  globalThis.URL = class extends original {
    constructor(input: string | URL, base?: string | URL) {
      assert.ok(String(input).length + String(base ?? "").length <= 4096, "Payload-wide native URL call");
      super(input, base);
    }
  };
  const prefix = "https://example.test/joined\n", payloadLength = 16 * 4096;
  let offset = 0, peak = 0;
  const context = {
    command: "htmlq", args: [], fs, cwd: "/scratch", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {
      const encode = (value: string) => new TextEncoder().encode(value), chunk = encode("x".repeat(4096));
      yield encode('<base href="https://example.test/');
      for (let i = 0; i < 16; i++) yield chunk;
      yield encode('/file"><a href="../joined">A</a><a href="////');
      for (let i = 0; i < 16; i++) yield chunk;
      yield encode('">B</a>');
    })(),
    stdout: { async write(bytes: Uint8Array) {
      peak = Math.max(peak, bytes.length); await new Promise<void>(resolve => setImmediate(resolve));
      for (const byte of bytes) {
        assert.equal(byte, offset < prefix.length ? prefix.charCodeAt(offset) : offset < prefix.length + payloadLength ? 120 : 10);
        offset++;
      }
    } }, stderr: { async write() { assert.fail("Unexpected diagnostic"); } }
  } as unknown as CommandContext;
  try {
    assert.equal((await htmlq(context, { selector: "a", attributes: ["href"], detectBase: true })).exitCode, 0);
    assert.equal(offset, prefix.length + payloadLength + 1); assert.ok(peak <= 16384);
    assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
  } finally { globalThis.URL = original; }
});


test("retained-limit rejection bounds storage operations and permits recovery", async t => {
  const fs = createMemoryFuseFileSystem();
  let reads = 0, appends = 0, output = "", returned = 0;
  const read = PagedStorage.prototype.read, append = PagedStorage.prototype.append;
  t.mock.method(PagedStorage.prototype, "read", function (this: PagedStorage, ...args: Parameters<typeof read>) {
    reads++; return read.apply(this, args);
  });
  t.mock.method(PagedStorage.prototype, "append", function (this: PagedStorage, ...args: Parameters<typeof append>) {
    appends++; return append.apply(this, args);
  });
  const invoke = (input: string) => htmlq({
    command: "htmlq", args: [], fs, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () { try { yield new TextEncoder().encode(input); } finally { returned++; } })(),
    stdout: { async write(bytes: Uint8Array) { output += new TextDecoder().decode(bytes); } },
    stderr: { async write() {} }
  } as unknown as CommandContext, {
    selector: "p", text: true,
    limits: { inputBytes: 98304, decodedBytes: 98304, retainedBytes: defaultStorageCacheBytes + 98304, outputBytes: 98304 }
  });
  const result = await invoke("<p>x</p>".repeat(400));
  assert.equal(result.exitCode, 1);
  assert.equal(result.error?.code, "E_LIMIT");
  assert.equal(output, "");
  assert.ok(reads < 5000, `Rejection performed ${reads} storage reads`);
  assert.ok(appends < 1600, `Rejection allocated ${appends} storage records`);
  assert.deepEqual(await readFuseDirectory(fs, "/"), []);
  assert.equal((await invoke("<p>small</p>")).exitCode, 0);
  assert.equal(output, "small\n");
  assert.equal(returned, 2);
  assert.deepEqual(await readFuseDirectory(fs, "/"), []);
});
