import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { createFindCommand } from "./index.js";

const day = 86_400_000_000_000n;
async function fixture(t: TestContext, ages: Record<string, bigint> = { a: day * 3n / 2n }, missing?: "atimeNs" | "ctimeNs") {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await mkdirFusePath(fs, "/tree");
  for (const name of Object.keys(ages)) await writeFuseFile(fs, `/tree/${name}`, new Uint8Array());
  const lookup = fs.lookup.bind(fs);
  t.mock.method(fs, "lookup", async (...args: Parameters<typeof lookup>) => {
    const entry = await lookup(...args);
    const name = new TextDecoder().decode(args[1]);
    if (!Object.hasOwn(ages, name)) return entry;
    const attr = { ...entry.attr, ctimeNs: 0n, atimeNs: ages[name], mtimeNs: day * 100n };
    if (missing) delete attr[missing];
    return { ...entry, attr };
  });
  t.mock.method(fs, "open", async () => { throw new Error("metadata predicates must not open payloads"); });
  return fs;
}

async function run(fs: CommandContext["fs"], args: string[], options: Partial<CommandContext> = {}, maxDirectoryEntries?: number) {
  let stdout = "", stderr = "";
  const result = await createFindCommand(maxDirectoryEntries === undefined ? {} : { limits: { maxDirectoryEntries } }).execute({
    command: "find", args, cwd: "/", env: {}, fs, stdin: toByteSource(""),
    signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }, ...options,
  });
  return { ...result, stdout, stderr };
}

// GNU findutils 4.9.0 parser.c parse_used and pred.c pred_used/pred_timewindow:
// negative ages never match; unsigned n selects [n - 1, n) days, signs are strict.
for (const [operand, names] of [
  ["0", []], ["1", ["zero", "below"]], ["2", ["exact", "above", "half"]],
  ["+1", ["above", "half", "two"]], ["-1", ["zero", "below"]],
  ["+0", ["below", "exact", "above", "half", "two"]], ["-0", []], ["01", ["zero", "below"]],
] as const) {
  test(`find -used ${operand} compares access minus change time at nanosecond day boundaries`, async t => {
    const ages = { negative: -1n, zero: 0n, below: day - 1n, exact: day, above: day + 1n, half: day * 3n / 2n, two: day * 2n };
    const fs = await fixture(t, ages);
    t.mock.method(Date, "now", () => 0);
    assert.deepEqual(await run(fs, [...Object.keys(ages).map(name => `/tree/${name}`), "-used", operand]), {
      exitCode: 0, stdout: names.map(name => `/tree/${name}\n`).join(""), stderr: "",
    });
  });
}

for (const field of ["atimeNs", "ctimeNs"] as const) {
  test(`find -used reports missing ${field} without falling back to mtime`, async t => {
    const fs = await fixture(t, undefined, field);
    const result = await run(fs, ["/tree/a", "-used", "+1"]);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes("timestamp unavailable"), result.stderr);
    assert.deepEqual(await run(fs, ["/tree/a", "-true", "-o", "-used", "+1"]), {
      exitCode: 0, stdout: "/tree/a\n", stderr: "",
    });
  });
}

for (const operand of [undefined, "", "+", "-", "x", "1.5", "--1", "++1", "1e2", " 1"]) {
  test(`find rejects -used ${JSON.stringify(operand)} before deleting or looking up files`, async t => {
    const fs = await fixture(t);
    const lookup = t.mock.method(fs, "lookup");
    let live = 0;
    const result = await run(fs, ["/tree/a", "-delete", "-used", ...(operand === undefined ? [] : [operand])], {
      memoryBudget: { reserve(bytes) { live += bytes; return () => { live -= bytes; }; } },
    });
    assert.equal(result.exitCode, 2);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes(operand === undefined ? "-used requires an argument" : "invalid time"), result.stderr);
    assert.equal(lookup.mock.callCount(), 0);
    assert.equal(live, 0);
    assert.ok(await statFusePath(fs, "/tree/a"));
  });
}

for (const outcome of ["match", "missing", "cancel", "budget"] as const) {
  test(`find -used releases metadata and admitted storage after ${outcome}`, async t => {
    const fs = await fixture(t, undefined, outcome === "missing" ? "ctimeNs" : undefined);
    const controller = new AbortController();
    const reason = new Error("owner stopped");
    let acquired = 0, live = 0;
    const lookup = fs.lookup.bind(fs);
    t.mock.method(fs, "lookup", async (...args: Parameters<typeof lookup>) => {
      assert.ok(live > 0, "admit expression before metadata lookup");
      const entry = await lookup(...args);
      acquired++;
      if (outcome === "cancel") controller.abort(reason);
      return entry;
    });
    const forget = t.mock.method(fs, "forget");
    const promise = run(fs, ["/tree/a", "-used", "+1"], {
      signal: controller.signal,
      checkBudget() { if (outcome === "budget" && acquired) throw reason; },
      memoryBudget: { reserve(bytes) { live += bytes; return () => { live -= bytes; }; } },
    });
    if (outcome === "cancel" || outcome === "budget") await assert.rejects(promise, error => error === reason);
    else {
      const result = await promise;
      assert.equal(result.exitCode, outcome === "missing" ? 1 : 0, result.stderr);
      assert.equal(result.stdout, outcome === "missing" ? "" : "/tree/a\n");
    }
    assert.ok(acquired > 0);
    assert.equal(forget.mock.callCount(), acquired);
    assert.equal(live, 0);
  });
}

test("find -used fetches directory leaf metadata and preserves directory admission caps", async t => {
  const fs = await fixture(t, { a: day * 3n / 2n, b: 0n });
  assert.deepEqual(await run(fs, ["/tree", "-mindepth", "1", "-type", "f", "-used", "+1"]), {
    exitCode: 0, stdout: "/tree/a\n", stderr: "",
  });
  const limited = await run(fs, ["/tree", "-mindepth", "1", "-used", "+1"], {}, 1);
  assert.equal(limited.exitCode, 1);
  assert.ok(limited.stderr.includes("EFBIG"), limited.stderr);
});
