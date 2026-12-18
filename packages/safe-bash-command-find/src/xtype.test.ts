import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { FsError, toByteSource, type CommandContext } from "safe-bash-contracts";
import { createFindCommand } from "./index.js";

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

// GNU findutils 4.9.0, Type: -xtype tests the type that -type does not
// check for a symlink. -H follows only command-line roots.
for (const follow of ["-P", "-L", "-H"]) {
  for (const nested of [false, true]) {
    test(`find ${follow} -xtype handles ${nested ? "nested" : "root"} links and ordinary entries`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      await mkdirFusePath(fs, "/tree/directory", { recursive: true });
      await writeFuseFile(fs, "/tree/file", new Uint8Array());
      await symlinkFusePath(fs, "file", "/tree/link-file");
      await symlinkFusePath(fs, "directory", "/tree/link-directory");
      await symlinkFusePath(fs, "missing", "/tree/dangling");
      await symlinkFusePath(fs, "file/child", "/tree/non-dir");
      const follows = follow === "-L" || follow === "-H" && !nested;
      const roots = nested ? ["/tree", "-mindepth", "1", "-maxdepth", "1"]
        : ["/tree/dangling", "/tree/directory", "/tree/file", "/tree/link-directory", "/tree/link-file", "/tree/non-dir", "-maxdepth", "0"];
      for (const [kind, expected] of [
        ["f", follows ? ["file"] : ["file", "link-file"]],
        ["d", follows ? ["directory"] : ["directory", "link-directory"]],
        ["l", follows ? ["dangling", "link-directory", "link-file", "non-dir"] : ["dangling", "non-dir"]],
        ["f,d", follows ? ["directory", "file"] : ["directory", "file", "link-directory", "link-file"]],
      ] as const) {
        assert.deepEqual(await run(fs, [follow, ...roots, "-xtype", kind]), {
          exitCode: 0, stdout: expected.map(name => `/tree/${name}\n`).join(""), stderr: "",
        });
      }
      assert.deepEqual(await run(fs, [follow, ...roots, "-type", "l"]), {
        exitCode: 0, stdout: (follows ? ["dangling", "non-dir"] : ["dangling", "link-directory", "link-file", "non-dir"]).map(name => `/tree/${name}\n`).join(""), stderr: "",
      });
    });
  }
}

for (const operand of [undefined, "x", "", "f,x"]) {
  test(`find rejects invalid -xtype operand ${JSON.stringify(operand)} before lookup`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const lookup = t.mock.method(fs, "lookup");
    const result = await run(fs, ["/missing", "-xtype", ...(operand === undefined ? [] : [operand])]);
    assert.equal(result.exitCode, 2);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes(operand === undefined ? "-xtype requires an argument" : "unsupported file type"), result.stderr);
    assert.equal(lookup.mock.callCount(), 0);
  });
}

for (const outcome of ["match", "dangling", "non-directory target", "denied", "cancel", "budget", "short-circuit"] as const) {
  test(`find -xtype retains metadata-only access and releases resources after ${outcome}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/target", new Uint8Array());
    const dangling = outcome === "dangling" || outcome === "non-directory target";
    await symlinkFusePath(fs, outcome === "dangling" ? "/missing" : outcome === "non-directory target" ? "/target/child" : "/target", "/link");
    const controller = new AbortController();
    const reason = new Error("owner stopped");
    let acquired = 0, live = 0, targetLookups = 0;
    const lookup = fs.lookup.bind(fs);
    t.mock.method(fs, "lookup", async (...args: Parameters<typeof lookup>) => {
      assert.ok(live > 0, "expression admitted before lookup");
      if (new TextDecoder().decode(args[1]) === "target") {
        targetLookups++;
        if (outcome === "denied") throw new FsError("EACCES");
      }
      const result = await lookup(...args);
      acquired++;
      if (targetLookups && outcome === "cancel") controller.abort(reason);
      return result;
    });
    const forget = t.mock.method(fs, "forget");
    const open = t.mock.method(fs, "open", async () => { throw new Error("file payload opened"); });
    const promise = run(fs, ["-P", "/link", "-maxdepth", "0", ...(outcome === "short-circuit" ? ["-false"] : []), "-xtype", dangling ? "l" : "f"], {
      signal: controller.signal,
      checkBudget() { if (outcome === "budget" && targetLookups) throw reason; },
      memoryBudget: { reserve(bytes) { live += bytes; return () => { live -= bytes; }; } },
    });
    if (outcome === "cancel" || outcome === "budget") await assert.rejects(promise, error => error === reason);
    else {
      const result = await promise;
      assert.equal(result.exitCode, outcome === "denied" ? 1 : 0, result.stderr);
      assert.equal(result.stdout, outcome === "denied" || outcome === "short-circuit" ? "" : "/link\n");
      if (outcome === "denied") assert.ok(result.stderr.includes("EACCES"), result.stderr);
      else assert.equal(result.stderr, "");
    }
    assert.equal(open.mock.callCount(), 0);
    assert.equal(forget.mock.callCount(), acquired);
    assert.equal(live, 0);
    if (outcome === "short-circuit") assert.equal(targetLookups, 0);
  });
}

test("find -xtype preserves caller directory admission limits", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await mkdirFusePath(fs, "/tree");
  await writeFuseFile(fs, "/tree/a", new Uint8Array());
  await symlinkFusePath(fs, "a", "/tree/b");
  const result = await run(fs, ["/tree", "-xtype", "f"], {}, 1);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("EFBIG"), result.stderr);
});
