import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, type FuseDirectoryEntry } from "@poe-code/safe-fs";
import { createByteDirectoryReader, createDirectoryReader } from "./commands/directory-admission.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

for (const kind of ["byte", "text"] as const) {
  for (const reversed of [false, true]) {
    test(`${kind} directory budgets (${reversed ? "reverse" : "sorted"})`, async t => {
      const backing = createMemoryFuseFileSystem();
      t.after(() => backing.destroy());
      let names: string[] = [];
      let delivered = 0;
      let closed = false;
      let failCleanup = false;
      const fs = {
        ...backing,
        async readdir(...args: Parameters<typeof backing.readdir>) {
          const [, , offset, maximum] = args;
          assert.ok(maximum <= 1000, "directory pages remain bounded");
          const start = Number(offset);
          const entries: FuseDirectoryEntry[] = names.slice(start, start + maximum).map((name, index) => ({
            name: encoder.encode(name), type: "file", nextOffset: BigInt(start + index + 1),
          }));
          delivered += entries.length;
          return { entries, eof: start + entries.length === names.length };
        },
        async releasedir(...args: Parameters<typeof backing.releasedir>) {
          closed = true;
          await backing.releasedir(...args);
          if (failCleanup) throw new Error("cleanup failure");
        },
      };
      const open = t.mock.method(fs, "opendir");
      const close = t.mock.method(fs, "releasedir");
      const read = kind === "byte" ? createByteDirectoryReader() : createDirectoryReader();
      const sentinel = new Error("execution budget exhausted");
      for (const size of [4, 7, 8, 257, 1024]) {
        names = Array.from({ length: size }, (_, index) => `entry-${String(index).padStart(4, "0")}`);
        if (reversed) names.reverse();
        delivered = 0;
        const before = open.mock.callCount();
        await assert.rejects(read({ fs, signal: new AbortController().signal, checkBudget() { throw sentinel; } }, "/", true), error => error === sentinel);
        assert.equal(open.mock.callCount(), before, "reject before opening the directory");
        assert.equal(delivered, 0);

        let checks = 0;
        closed = false;
        failCleanup = true;
        await assert.rejects(read({ fs, signal: new AbortController().signal, checkBudget() {
          if (++checks === 3) throw sentinel;
        } }, "/", true), error => error === sentinel);
        assert.equal(closed, true, "release directory on collection failure");
        assert.ok(delivered <= 128, "stop within the first bounded page");
        failCleanup = false;

        let collectionChecks = 0;
        using unordered = await read({ fs, signal: new AbortController().signal, checkBudget() { collectionChecks++; } }, "/");
        assert.deepEqual(unordered.map(entry => typeof entry.name === "string" ? entry.name : decoder.decode(entry.name)), names);
        checks = 0;
        await assert.rejects(read({ fs, signal: new AbortController().signal, checkBudget() {
          if (++checks === collectionChecks + 3) throw sentinel;
        } }, "/", true), error => error === sentinel);

        checks = 0;
        using ordered = await read({ fs, signal: new AbortController().signal, checkBudget() { checks++; } }, "/", true);
        assert.deepEqual(ordered.map(entry => typeof entry.name === "string" ? entry.name : decoder.decode(entry.name)), [...names].sort());
        assert.ok(checks >= size);
        assert.ok(checks <= 5 * size * Math.ceil(Math.log2(size)), "work stays O(n log n)");
        if (!reversed) assert.ok(checks <= 5 * size, "sorted input stays O(n)");

        if (size === 1024) {
          const controller = new AbortController();
          checks = 0;
          let abort: ReturnType<typeof setImmediate> | undefined;
          try {
            await assert.rejects(read({ fs, signal: controller.signal, checkBudget() {
              if (++checks === collectionChecks + 3) abort = setImmediate(() => controller.abort(sentinel));
            } }, "/", true), error => error === sentinel);
          } finally { if (abort) clearImmediate(abort); }
        }
      }
      assert.equal(open.mock.callCount(), close.mock.callCount());
    });
  }
}

test("directory ordering retains byte and UTF-16 name semantics", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const names = ["\u{10000}", "\ue000", "a", "é"];
  t.mock.method(fs, "readdir", async () => ({
    entries: names.map((name, index) => ({ name: encoder.encode(name), type: "file" as const, nextOffset: BigInt(index + 1) })), eof: true,
  }));
  const context = { fs, signal: new AbortController().signal };
  using textEntries = await createDirectoryReader()(context, "/", true);
  using byteEntries = await createByteDirectoryReader()(context, "/", true);
  assert.deepEqual(textEntries.map(entry => entry.name), ["a", "é", "\u{10000}", "\ue000"]);
  assert.deepEqual(byteEntries.map(entry => decoder.decode(entry.name)), ["a", "é", "\ue000", "\u{10000}"]);
});
