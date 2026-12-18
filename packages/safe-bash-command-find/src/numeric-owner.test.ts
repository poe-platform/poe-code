import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource, type CommandContext, type FuseFileSystem } from "safe-bash-contracts";
import { createFindCommand } from "./index.js";

async function run(fs: FuseFileSystem, args: string[], options: Partial<CommandContext> = {}, maxDirectoryEntries?: number) {
  let stdout = "", stderr = "";
  const result = await createFindCommand(maxDirectoryEntries === undefined ? {} : { limits: { maxDirectoryEntries } }).execute({
    command: "find", args, cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    ...options,
  });
  return { ...result, stdout, stderr };
}

for (const field of ["uid", "gid"] as const) {
  test(`find -${field} compares exact, below and above using metadata only`, async t => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/input");
    for (const name of ["a", "b", "c"]) await writeFuseFile(fs, `/input/${name}`, new Uint8Array());
    const lookup = fs.lookup.bind(fs);
    const observed = t.mock.method(fs, "lookup", async (...args: Parameters<typeof lookup>) => {
      const entry = await lookup(...args);
      const name = new TextDecoder().decode(args[1]);
      return { ...entry, attr: { ...entry.attr, uid: 90, gid: 91, [field]: name === "a" ? 6 : name === "b" ? 7 : 8 } };
    });
    const forget = t.mock.method(fs, "forget");
    t.mock.method(fs, "open", async () => assert.fail("metadata predicates must not open file payloads"));
    let held = 0;
    const memoryBudget = { reserve(bytes: number) { held += bytes; return () => { held -= bytes; }; } };
    for (const [operand, expected] of [["7", "b"], ["0007", "b"], ["-7", "a"], ["+7", "c"], ["0", ""], ["-0", ""], ["+0", "abc"]]) {
      assert.deepEqual(await run(fs, ["/input", "-mindepth", "1", "-type", "f", `-${field}`, operand!], { memoryBudget }),
        { exitCode: 0, stdout: [...expected!].map(name => `/input/${name}\n`).join(""), stderr: "" });
      assert.equal(held, 0);
      assert.equal(forget.mock.callCount(), observed.mock.callCount(), "release all metadata lookups");
    }
    const limited = await run(fs, ["/input", `-${field}`, "7"], { memoryBudget }, 2);
    assert.notEqual(limited.exitCode, 0);
    assert.equal(limited.stdout, "");
    assert.equal(held, 0);
    assert.equal(forget.mock.callCount(), observed.mock.callCount());
  });

  test(`find -${field} reports missing metadata and continues to a valid entry`, async t => {
    const fs = createMemoryFuseFileSystem();
    for (const name of ["missing", "present"]) await writeFuseFile(fs, `/${name}`, new Uint8Array());
    const lookup = fs.lookup.bind(fs);
    const observed = t.mock.method(fs, "lookup", async (...args: Parameters<typeof lookup>) => {
      const entry = await lookup(...args);
      const attr = { ...entry.attr, uid: 7, gid: 8 };
      if (new TextDecoder().decode(args[1]) === "missing") Reflect.deleteProperty(attr, field);
      return { ...entry, attr };
    });
    const forget = t.mock.method(fs, "forget");
    const result = await run(fs, ["/missing", "/present", `-${field}`, field === "uid" ? "7" : "8"]);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "/present\n");
    assert.ok(result.stderr.includes(`${field} unavailable`), result.stderr);
    assert.equal(forget.mock.callCount(), observed.mock.callCount());
  });

  test(`find -${field} validates operands before actions or traversal`, async t => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/keep", new Uint8Array());
    const lookup = t.mock.method(fs, "lookup");
    for (const operands of [[], [""], ["+"], ["-"], ["++7"], ["+-7"], ["--7"], ["-+7"], ["7.1"], ["1e2"], [" 7"], ["7x"], ["9007199254740992"]]) {
      const result = await run(fs, ["/keep", "-print", "-delete", `-${field}`, ...operands]);
      assert.equal(result.exitCode, 2, JSON.stringify(operands));
      assert.equal(result.stdout, "");
      assert.ok(result.stderr.includes(operands.length ? "invalid" : "requires"), result.stderr);
      assert.equal(lookup.mock.callCount(), 0);
    }
    assert.equal((await statFusePath(fs, "/keep")).type, "file");
  });
}

for (const failure of ["memory", "work", "abort"] as const) {
  test(`find ownership selection honors ${failure} denial before traversal`, async t => {
    const fs = createMemoryFuseFileSystem();
    const lookup = t.mock.method(fs, "lookup");
    const reason = new Error("ownership denied");
    await assert.rejects(run(fs, ["/a", "-uid", "7", "-gid", "8"],
      failure === "memory" ? { memoryBudget: { reserve() { throw reason; } } }
        : failure === "work" ? { checkBudget() { throw reason; } }
          : { signal: AbortSignal.abort(reason) }), error => error === reason);
    assert.equal(lookup.mock.callCount(), 0);
  });
}

test("find yields while parsing long numeric owners and releases admission on cancellation", async t => {
  const fs = createMemoryFuseFileSystem();
  const lookup = t.mock.method(fs, "lookup");
  const abort = new AbortController();
  const reason = new Error("stop parsing owner");
  let held = 0;
  const timer = setImmediate(() => abort.abort(reason));
  try {
    await assert.rejects(run(fs, ["/a", "-uid", "0".repeat(100_000)], {
      signal: abort.signal,
      memoryBudget: { reserve(bytes) { held += bytes; return () => { held -= bytes; }; } },
    }), error => error === reason);
  } finally { clearImmediate(timer); }
  assert.equal(lookup.mock.callCount(), 0);
  assert.equal(held, 0);
});
