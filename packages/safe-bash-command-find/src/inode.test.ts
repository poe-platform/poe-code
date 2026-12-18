import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { createFindCommand } from "./index.js";

async function fixture(t: TestContext, inodes: Record<string, bigint | undefined> = { a: 42n, b: 43n }) {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await mkdirFusePath(fs, "/tree");
  for (const name of Object.keys(inodes)) await writeFuseFile(fs, `/tree/${name}`, new Uint8Array());
  const lookup = fs.lookup.bind(fs);
  t.mock.method(fs, "lookup", async (...args: Parameters<typeof lookup>) => {
    const entry = await lookup(...args);
    const name = new TextDecoder().decode(args[1]);
    if (!Object.hasOwn(inodes, name)) return entry;
    const { ino: ignored, ...attr } = entry.attr;
    return { ...entry, attr: { ...attr, ...(inodes[name] === undefined ? {} : { ino: inodes[name] }) } };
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

// GNU findutils 4.9.0, Hard Links: -inum n selects the displayed inode;
// +n and -n compare strictly above and below n.
for (const [operand, names] of [["42", ["a"]], ["43", ["b"]], ["+42", ["b"]], ["-43", ["a"]], ["+43", []], ["-42", []], ["00042", ["a"]]] as const) {
  test(`find -inum ${operand} compares display inode numbers on directory leaves`, async t => {
    const fs = await fixture(t);
    assert.deepEqual(await run(fs, ["/tree", "-mindepth", "1", "-type", "f", "-inum", operand]), {
      exitCode: 0, stdout: names.map(name => `/tree/${name}\n`).join(""), stderr: "",
    });
  });
}

test("find -inum preserves bigint precision and zero", async t => {
  const fs = await fixture(t, { a: 9007199254740992n, b: 9007199254740993n, zero: 0n });
  for (const [operand, name] of [["9007199254740993", "b"], ["+9007199254740992", "b"], ["0", "zero"]]) {
    assert.deepEqual(await run(fs, ["/tree", "-mindepth", "1", "-inum", operand!]), {
      exitCode: 0, stdout: `/tree/${name}\n`, stderr: "",
    });
  }
});

for (const outcome of ["match", "missing", "cancel", "budget"] as const) {
  test(`find -inum releases metadata and admitted storage after ${outcome}`, async t => {
    const fs = await fixture(t, { a: outcome === "missing" ? undefined : 42n });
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
    const promise = run(fs, ["/tree/a", "-inum", "42"], {
      signal: controller.signal,
      checkBudget() { if (outcome === "budget" && acquired) throw reason; },
      memoryBudget: { reserve(bytes) { live += bytes; return () => { live -= bytes; }; } },
    });
    if (outcome === "cancel" || outcome === "budget") await assert.rejects(promise, error => error === reason);
    else {
      const result = await promise;
      assert.equal(result.exitCode, outcome === "missing" ? 1 : 0, result.stderr);
      assert.equal(result.stdout, outcome === "missing" ? "" : "/tree/a\n");
      if (outcome === "missing") assert.ok(result.stderr.includes("inode number unavailable"), result.stderr);
      else assert.equal(result.stderr, "");
    }
    assert.equal(forget.mock.callCount(), acquired);
    assert.equal(live, 0);
  });
}

for (const operand of [undefined, "", "+", "-", "1.5", "0x2a", "42x", "--42", " 42"]) {
  test(`find validates -inum ${JSON.stringify(operand)} before actions or lookup`, async t => {
    const fs = await fixture(t);
    const lookup = t.mock.method(fs, "lookup");
    const result = await run(fs, ["/tree/a", "-delete", "-inum", ...(operand === undefined ? [] : [operand])]);
    assert.equal(result.exitCode, 2);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes(operand === undefined ? "-inum requires an argument" : "invalid inode number"), result.stderr);
    assert.equal(lookup.mock.callCount(), 0);
  });
}

test("find -inum follows the selected symlink policy and short circuits unavailable metadata", async t => {
  const fs = await fixture(t, { a: 42n, missing: undefined });
  await symlinkFusePath(fs, "a", "/tree/link");
  for (const follow of ["-P", "-L", "-H"]) {
    assert.deepEqual(await run(fs, [follow, "/tree/link", "-inum", "42"]), {
      exitCode: 0, stdout: follow === "-P" ? "" : "/tree/link\n", stderr: "",
    });
  }
  assert.deepEqual(await run(fs, ["/tree/missing", "-true", "-o", "-inum", "42"]), {
    exitCode: 0, stdout: "/tree/missing\n", stderr: "",
  });
  const limited = await run(fs, ["/tree", "-inum", "42"], {}, 1);
  assert.equal(limited.exitCode, 1);
  assert.ok(limited.stderr.includes("EFBIG"), limited.stderr);
});
