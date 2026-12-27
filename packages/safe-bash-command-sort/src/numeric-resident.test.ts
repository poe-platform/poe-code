import assert from "node:assert/strict";
import { createHook } from "node:async_hooks";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { PagedStorageCache } from "@poe-code/safe-fs/storage";
import { FsError, toByteSource, type CommandContext } from "safe-bash-contracts";
import { createSortCommand } from "./index.js";
import { SortWork } from "./work.js";

function context(input: string, args = ["-n", "-S64M"]): CommandContext & { output: Uint8Array[] } {
  const output: Uint8Array[] = [];
  return {
    command: "sort", args, fs: createMemoryFuseFileSystem(), cwd: "/", env: { LC_ALL: "C" },
    signal: new AbortController().signal, stdin: toByteSource(input), output,
    stdout: { async write(bytes) { output.push(new Uint8Array(bytes)); } },
    stderr: { async write(bytes) { assert.fail(Buffer.from(bytes).toString()); } },
    onInternalError(error) { throw error; },
  };
}

for (const keyed of [false, true]) test(`resident ${keyed ? "keyed " : ""}numeric comparisons avoid per-comparison promise chains`, async t => {
  const count = 1000;
  const values = Array.from({ length: count }, (_, i) => (Math.imul(i + 1, 48271) >>> 0) % count);
  const line = (value: number) => keyed ? `item\tcategory\tpayload\t${value}\ttail` : String(value);
  const ctx = context(values.map(line).join("\n") + "\n", keyed ? ["-k4,4n"] : undefined);
  const opened = ctx.fs.createAnonymous = t.mock.fn(ctx.fs.createAnonymous!);
  let promises = 0;
  const hook = createHook({ init(_id, type) { if (type === "PROMISE") promises++; } });
  try {
    hook.enable();
    const result = await createSortCommand().execute(ctx);
    hook.disable();
    assert.equal(result.exitCode, 0);
    assert.equal(Buffer.concat(ctx.output).toString(), values.sort((a, b) => a - b).map(line).join("\n") + "\n");
    assert.equal(opened.mock.callCount(), 0);
    // Input/output own async lifetimes, but comparisons should usually be synchronous.
    assert.ok(promises < 100_000, `created ${promises} promises for ${count} resident records`);
  } finally { hook.disable(); }
});

for (const failure of ["scheduled cancellation", "checkpoint rejection"] as const) {
  for (const keyed of [false, true]) test(`resident ${keyed ? "keyed " : ""}numeric sorting preserves ${failure}`, async t => {
    const ctx = context("", keyed ? ["-k4,4n"] : undefined);
    const controller = new AbortController(), reason = new FsError("EIO");
    const errors: Uint8Array[] = [];
    let inputFinished = false;
    const charge = SortWork.prototype.charge;
    if (failure === "checkpoint rejection") {
      t.mock.method(SortWork.prototype, "charge", function (this: SortWork, units?: number) {
        if (inputFinished && units !== undefined && units > 1) return Promise.reject(reason);
        return charge.call(this, units);
      });
    }
    const input = Array.from({ length: 1000 }, (_, i) => keyed ? `a\tb\tc\t${1000 - i}` : String(1000 - i)).join("\n") + "\n";
    const stdin = (async function* () {
      yield Buffer.from(input);
      inputFinished = true;
      if (failure === "scheduled cancellation") setImmediate(() => controller.abort(reason));
    })();
    const pending = Promise.resolve(createSortCommand().execute({
      ...ctx, stdin, signal: controller.signal,
      stderr: { async write(bytes) { errors.push(new Uint8Array(bytes)); } },
    }));
    if (failure === "scheduled cancellation") await assert.rejects(pending, error => error === reason);
    else {
      assert.equal((await pending).exitCode, 2);
      assert.equal(Buffer.concat(errors).toString(), "sort: EIO: input/output error\n");
    }
    assert.equal(inputFinished, true);
    assert.equal(ctx.output.length, 0);
  });
}

test("numeric keys spill within the shared cache budget and release storage", async t => {
  const rows = Array.from({ length: 2500 }, (_, i) => `row\t${"x".repeat(100)}\tpayload\t${2500 - i}`);
  const ctx = context(rows.join("\n") + "\n", ["-k4,4n", "-S1M"]);
  const opened = ctx.fs.createAnonymous = t.mock.fn(ctx.fs.createAnonymous!);
  const released = t.mock.method(ctx.fs, "release");
  const caches = new Set<PagedStorageCache>();
  let peak = 0;
  const retain = PagedStorageCache.prototype.retain;
  t.mock.method(PagedStorageCache.prototype, "retain", function (this: PagedStorageCache, ...args: Parameters<typeof retain>) {
    retain.apply(this, args);
    caches.add(this);
    peak = Math.max(peak, this.residentBytes);
  });
  assert.equal((await createSortCommand().execute(ctx)).exitCode, 0);
  assert.equal(Buffer.concat(ctx.output).toString(), rows.reverse().join("\n") + "\n");
  assert.ok(opened.mock.callCount() > 0);
  assert.equal(released.mock.callCount(), opened.mock.callCount());
  assert.equal(caches.size, 1);
  assert.ok(peak <= 1024 * 1024 / 4);
  for (const cache of caches) assert.equal(cache.residentBytes, 0);
});
