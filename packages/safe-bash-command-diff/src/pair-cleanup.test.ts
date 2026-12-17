import assert from "node:assert/strict";
import test from "node:test";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { IndexedDocument } from "safe-bash-diff-engine/document";
import { createDiffCommand } from "./index.js";
import { filesystem } from "./helpers.test-support.js";

for (const flags of [["-ri"], ["-ri", "--strip-trailing-cr"], ["-rI", "\\(old\\)\\1"], ["-rU0", "-F", "\\(head\\)\\1"]]) {
  test(`recursive pair callbacks stay bounded: ${flags}`, async () => {
    const counts: number[] = [];
    for (const count of [1, 12]) {
      const fs = await filesystem(Object.fromEntries(Array.from({ length: count }, (_, index) => [
        [`left/${index}`, "headhead\r\noldold\r\n"], [`right/${index}`, "headhead\r\nnewnew\r\n"],
      ]).flat()));
      const cleanups: (() => void | Promise<void>)[] = [];
      let stdout = "", stderr = "";
      const result = await createDiffCommand().execute({
        command: "diff", args: [...flags, "left", "right"], fs, cwd: "/work", env: {},
        signal: new AbortController().signal, stdin: toByteSource(""),
        registerCleanup(cleanup) { cleanups.push(cleanup); },
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 1, stderr);
      assert.equal(stderr, "");
      assert.ok(stdout.includes("newnew"));
      counts.push(cleanups.length);
      await Promise.all(cleanups.map(cleanup => cleanup()));
      await fs.destroy();
    }
    assert.equal(counts[1], counts[0], "completed pairs must not retain invocation callbacks");
  });
}

for (const failure of ["teardown", "close"] as const) test(`active pair cleanup survives ${failure}`, async t => {
  const fs = await filesystem({ "left/a": "old\n", "right/a": "new\n", "left/b": "old\n", "right/b": "new\n" });
  const cleanups: (() => void | Promise<void>)[] = [];
  const stores = new Set<PagedStorage>();
  const allocate = PagedStorage.prototype.allocate, close = PagedStorage.prototype.close;
  t.mock.method(PagedStorage.prototype, "allocate", function (this: PagedStorage, length: number) {
    stores.add(this);
    return allocate.call(this, length);
  });
  let failedStore: PagedStorage | undefined, fail = true;
  t.mock.method(PagedStorage.prototype, "close", function (this: PagedStorage) {
    if (this === failedStore && fail) { fail = false; throw new Error("injected close failure"); }
    return close.call(this);
  });
  const documentCloses = new Map<IndexedDocument, number>();
  const closeDocument = IndexedDocument.prototype.close;
  t.mock.method(IndexedDocument.prototype, "close", function (this: IndexedDocument) {
    documentCloses.set(this, (documentCloses.get(this) ?? 0) + 1);
    return closeDocument.call(this);
  });
  const load = IndexedDocument.prototype.load;
  let entered!: () => void, resume!: () => void;
  const active = new Promise<void>(resolve => { entered = resolve; });
  const paused = new Promise<void>(resolve => { resume = resolve; });
  let loads = 0;
  t.mock.method(IndexedDocument.prototype, "load", async function (this: IndexedDocument, ...args: Parameters<typeof load>) {
    if (++loads === 5) {
      await load.apply(this, args);
      failedStore = this.data;
      entered();
      if (failure === "teardown") await paused;
    } else await load.apply(this, args);
  });
  const context: CommandContext = {
    command: "diff", args: ["-ri", "left", "right"], fs, cwd: "/work", env: {},
    signal: new AbortController().signal, stdin: toByteSource(""),
    registerCleanup(cleanup) { cleanups.push(cleanup); },
    stdout: { async write() {} }, stderr: { async write() {} },
  };
  const running = createDiffCommand().execute(context);
  await active;
  const completed = new Map(documentCloses);
  assert.ok(completed.size > 0, "a previous pair has finished");
  if (failure === "teardown") {
    const results = await Promise.allSettled(cleanups.map(cleanup => Promise.resolve().then(cleanup)));
    assert.ok(results.some(result => result.status === "rejected"));
    for (const store of stores) assert.equal(Reflect.get(store, "pages").size, 0, "all admitted stores must close despite another callback failing");
    resume();
  }
  assert.equal((await running).exitCode, 2);
  const results = await Promise.allSettled(cleanups.map(cleanup => Promise.resolve().then(cleanup)));
  if (failure === "close") assert.ok(results.some(result => result.status === "rejected"), "failed pair cleanup stays registered");
  for (const [document, count] of completed) assert.equal(documentCloses.get(document), count, "completed pairs must leave the active fallback");
  assert.equal(fail, false);
  assert.ok(stores.size > 0);
  for (const store of stores) assert.equal(Reflect.get(store, "pages").size, 0, "fallback drains storage left by a failed close");
  await fs.destroy();
});
