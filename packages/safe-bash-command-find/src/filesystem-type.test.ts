import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { createFindCommand } from "./index.js";

async function fixture(t: TestContext, missing = false) {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await mkdirFusePath(fs, "/tree/remote", { recursive: true });
  await writeFuseFile(fs, "/tree/local", new Uint8Array());
  await writeFuseFile(fs, "/tree/remote/child", new Uint8Array());
  const original = fs.lookup.bind(fs);
  const lookup = t.mock.method(fs, "lookup", async (...args: Parameters<typeof original>) => {
    const entry = await original(...args);
    const name = new TextDecoder().decode(args[1]);
    const attr = { ...entry.attr, filesystemType: missing ? undefined : name === "remote" || name === "child" ? "remote-store" : "memory" };
    return { ...entry, attr };
  });
  const forget = t.mock.method(fs, "forget");
  const opendir = t.mock.method(fs, "opendir");
  const releasedir = t.mock.method(fs, "releasedir");
  t.mock.method(fs, "open", async () => { throw new Error("filesystem type must not open file payloads"); });
  return { fs, lookup, forget, opendir, releasedir };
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

// GNU findutils 4.9.0, Filesystems and Location Directives: exact type
// selection and %F output use the provider's exposed filesystem type.
for (const [operand, stdout] of [
  ["memory", "/tree\n/tree/local\n"],
  ["remote-store", "/tree/remote\n/tree/remote/child\n"],
  ["Memory", ""], ["mem*", ""], ["unknown", ""], ["", ""],
]) {
  test(`find -fstype ${JSON.stringify(operand)} matches the exact metadata string`, async t => {
    const { fs } = await fixture(t);
    assert.deepEqual(await run(fs, ["/tree", "-fstype", operand!]), { exitCode: 0, stdout, stderr: "" });
  });
}

test("find %F prints each entry's filesystem type with string width and precision", async t => {
  const { fs } = await fixture(t);
  assert.deepEqual(await run(fs, ["/tree", "-type", "f", "-printf", "%p:%F:[%8.3F][%-8.3F]\\n"]), {
    exitCode: 0, stdout: "/tree/local:memory:[     mem][mem     ]\n/tree/remote/child:remote-store:[     rem][rem     ]\n", stderr: "",
  });
});

test("find -fstype can prune a filesystem before opening its directory", async t => {
  const { fs, lookup, forget, opendir, releasedir } = await fixture(t);
  assert.deepEqual(await run(fs, ["/tree", "-fstype", "remote-store", "-prune", "-o", "-print"]), {
    exitCode: 0, stdout: "/tree\n/tree/local\n", stderr: "",
  });
  assert.ok(lookup.mock.calls.every(call => new TextDecoder().decode(call.arguments[1]) !== "child"));
  assert.equal(opendir.mock.callCount(), 1);
  assert.equal(releasedir.mock.callCount(), opendir.mock.callCount());
  assert.equal(forget.mock.callCount(), lookup.mock.callCount());
});

for (const args of [["-fstype", "memory"], ["-printf", "%F"]]) {
  test(`find ${args[0]} reports unavailable type only when evaluated`, async t => {
    const { fs } = await fixture(t, true);
    const result = await run(fs, ["/tree/local", ...args]);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes("filesystem type unavailable"), result.stderr);
    assert.deepEqual(await run(fs, ["/tree/local", "-print", "-o", ...args]), {
      exitCode: 0, stdout: "/tree/local\n", stderr: "",
    });
  });
}

test("find rejects a missing -fstype operand before deletion or lookup", async t => {
  const { fs, lookup } = await fixture(t);
  const result = await run(fs, ["/tree/local", "-delete", "-fstype"]);
  assert.equal(result.exitCode, 2);
  assert.ok(result.stderr.includes("-fstype requires an argument"), result.stderr);
  assert.equal(lookup.mock.callCount(), 0);
});

for (const args of [["-fstype", "memory"], ["-printf", "%F"]]) {
  for (const outcome of ["success", "missing", "cancel", "budget"] as const) {
    test(`find ${args[0]} releases metadata and storage after ${outcome}`, async t => {
      const { fs, lookup, forget, opendir, releasedir } = await fixture(t, outcome === "missing");
      const controller = new AbortController();
      const reason = new Error("owner stopped");
      let live = 0;
      const promise = run(fs, ["/tree", ...args], {
        signal: controller.signal,
        stdout: { async write() { if (outcome === "cancel") controller.abort(reason); } },
        checkBudget() { if (outcome === "budget" && lookup.mock.callCount()) throw reason; },
        memoryBudget: { reserve(bytes) { live += bytes; return () => { live -= bytes; }; } },
      });
      if (outcome === "cancel" || outcome === "budget") await assert.rejects(promise, error => error === reason);
      else assert.equal((await promise).exitCode, outcome === "missing" ? 1 : 0);
      assert.ok(lookup.mock.callCount() > 0);
      assert.equal(forget.mock.callCount(), lookup.mock.callCount());
      assert.equal(releasedir.mock.callCount(), opendir.mock.callCount());
      assert.equal(live, 0);
    });
  }
}

test("find filesystem type preserves the caller's directory cap", async t => {
  const { fs, opendir, releasedir } = await fixture(t);
  const result = await run(fs, ["/tree", "-fstype", "memory"], {}, 1);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("EFBIG"), result.stderr);
  assert.equal(releasedir.mock.callCount(), opendir.mock.callCount());
});
