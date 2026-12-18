import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { Budget } from "safe-bash-diff-engine/shared";
import { flags } from "./diff-options.js";
import { indexedDiff } from "./indexed.js";

for (const outcome of ["denied", "success", "work", "cancel"] as const) {
  test(`LCS row memory admission and lifetime: ${outcome}`, async t => {
    const rowSize = 16 * 1024 - 4;
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const controller = new AbortController();
    const denied = new Error("row memory denied"), cancelled = new Error("comparison cancelled");
    let live = 0, reservations = 0, releases = 0, allocations = 0, comparisons = 0, groupWrites = 0;
    const context: CommandContext = {
      command: "diff", args: [], cwd: "/", env: {}, fs,
      signal: controller.signal, stdin: toByteSource(""),
      stdout: { async write() {} }, stderr: { async write() {} },
      memoryBudget: { reserve(bytes) {
        // Document scratch has a separate owner; storage below never reserves.
        if (bytes !== rowSize) return () => {};
        reservations++;
        if (outcome === "denied") throw denied;
        live += bytes;
        return () => { live -= bytes; releases++; };
      } },
    };
    const budget = new Budget(context, { maxWork: 1000 });
    t.after(() => budget.close());
    t.mock.method(budget, "diffSource", (path: string) => toByteSource(path === "left" ? "a\n" : "b\n"));

    // Tiny storage doubles isolate the command row from page/cache allocations.
    const stores = new Map<PagedStorage, Uint8Array>();
    const allocate = PagedStorage.prototype.allocate;
    const matrices = new Set<PagedStorage>();
    t.mock.method(PagedStorage.prototype, "allocate", function (this: PagedStorage, length: number) {
      if (!stores.has(this)) stores.set(this, new Uint8Array(128));
      if (length === 16) matrices.add(this);
      return allocate.call(this, length);
    });
    t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
      if (matrices.has(this)) {
        comparisons++;
        assert.equal(live, rowSize, "row remains charged while reading the matrix");
        if (outcome === "work") budget.step(1001);
        if (outcome === "cancel") controller.abort(cancelled);
      }
      return stores.get(this)!.slice(position, position + length);
    });
    t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
      if (bytes.length === 40) {
        groupWrites++;
        assert.equal(live, rowSize, "row remains charged through edit-group construction");
      }
      stores.get(this)!.set(bytes, position);
    });
    const NativeUint8Array = globalThis.Uint8Array;
    globalThis.Uint8Array = new Proxy(NativeUint8Array, {
      construct(target, args) {
        if (args[0] === rowSize) {
          allocations++;
          assert.equal(live, rowSize, "reserve before allocating the row");
        }
        return Reflect.construct(target, args);
      },
    });
    t.after(() => { globalThis.Uint8Array = NativeUint8Array; });

    let output = "";
    const comparison = indexedDiff(budget, flags(["left", "right"]), "left", "right", false,
      async bytes => {
        assert.equal(live, 0, "row retires before rendering");
        output += new TextDecoder().decode(bytes);
      }, { left: "left", right: "right", leftMtimeNs: undefined, rightMtimeNs: undefined }, {}, budget);
    if (outcome === "success") {
      assert.deepEqual(await comparison, { different: true, trouble: false });
      assert.equal(output, "1c1\n< a\n---\n> b\n");
      assert.ok(groupWrites > 0);
    } else {
      await assert.rejects(comparison, outcome === "work" ? /work limit exceeded/ : error => error === (outcome === "denied" ? denied : cancelled));
      assert.equal(output, "");
    }
    assert.equal(reservations, 1);
    assert.equal(allocations, outcome === "denied" ? 0 : 1);
    assert.equal(releases, outcome === "denied" ? 0 : 1);
    assert.equal(live, 0);
    assert.equal(comparisons > 0, outcome !== "denied");
  });
}
