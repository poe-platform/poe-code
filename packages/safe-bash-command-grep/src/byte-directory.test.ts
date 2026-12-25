import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, FsError, toByteSource } from "safe-bash-contracts";
import { createGrepCommand } from "./index.js";
import { createGrepAliases } from "./aliases.js";

// A byte-capable provider backed by MemoryFS; MemoryFS itself remains UTF-8 only.
async function fixture() {
  const memory = createMemoryFuseFileSystem();
  await mkdirFusePath(memory, "/workspace/raw-dir", { recursive: true });
  await writeFuseFile(memory, "/workspace/raw-dir/raw-file", Buffer.from("hit\n"));
  await writeFuseFile(memory, "/workspace/plain", Buffer.from("hit\n"));
  const names = new Map([["raw-dir", Buffer.from([100, 254])], ["raw-file", Buffer.from([102, 255])]]);
  return { ...memory,
    async lookup(parent: Parameters<typeof memory.lookup>[0], name: Uint8Array, options?: Parameters<typeof memory.lookup>[2]) {
      const original = [...names].find(([, bytes]) => Buffer.from(name).equals(bytes))?.[0];
      return memory.lookup(parent, original ? Buffer.from(original) : name, options);
    },
    async readdir(...args: Parameters<typeof memory.readdir>) {
      const page = await memory.readdir(...args);
      return { ...page, entries: page.entries.map(entry => ({ ...entry, name: names.get(Buffer.from(entry.name).toString()) ?? entry.name })) };
    },
  };
}

// Recorded GNU grep 3.11 output, including invalid UTF-8 filename bytes.
for (const [flags, expected] of [
  ["-nH", "Li9k/i9m/zoxOmhpdAouL3BsYWluOjE6aGl0Cg=="],
  ["-nHZ", "Li9k/i9m/wAxOmhpdAouL3BsYWluADE6aGl0Cg=="],
  ["-lZ", "Li9k/i9m/wAuL3BsYWluAA=="],
  ["-cH", "Li9k/i9m/zoxCi4vcGxhaW46MQo="],
] as const) test(`grep preserves discovered filename bytes with ${flags}`, async t => {
  const fs = await fixture();
  t.after(() => fs.destroy());
  const values = createCommandArguments([flags, "-r", "hit", "."]);
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await createGrepCommand().execute({
    command: "grep", args: values.args, argumentValues: values, cwd: "/workspace", env: {}, fs,
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
  });
  assert.equal(Buffer.concat(stderr).toString(), "");
  assert.equal(result.exitCode, 0);
  assert.deepEqual(Buffer.concat(stdout), Buffer.from(expected, "base64"));
});

for (const command of createGrepAliases(createGrepCommand())) test(`${command.name} traverses byte directory names`, async t => {
  const fs = await fixture();
  t.after(() => fs.destroy());
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await command.execute({
    command: command.name, args: ["-nH", "-r", "hit", "."], cwd: "/workspace", env: {}, fs,
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
  });
  assert.equal(Buffer.concat(stderr).toString(), "");
  assert.equal(result.exitCode, 0);
  assert.deepEqual(Buffer.concat(stdout), Buffer.from("Li9k/i9m/zoxOmhpdAouL3BsYWluOjE6aGl0Cg==", "base64"));
});

for (const outcome of ["complete", "quiet", "memory limit", "input limit", "file limit", "abort", "provider error"] as const) {
  test(`byte traversal retains budgets and cleanup on ${outcome}`, async t => {
    const fs = await fixture();
    t.after(() => fs.destroy());
    const controller = new AbortController();
    const reason = new Error("cancel byte traversal");
    let live = 0, peak = 0, entries = 0, inputBytes = 0;
    const readdir = fs.readdir;
    t.mock.method(fs, "readdir", async (...args: Parameters<typeof readdir>) => {
      if (++entries === 2 && outcome === "provider error") throw new FsError("EACCES");
      return readdir(...args);
    });
    const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
    const result = createGrepCommand(outcome === "file limit" ? { maxFileBytes: 3 } : {}).execute({
      command: "grep", args: [outcome === "quiet" ? "-qr" : "-r", "hit", "."], cwd: "/workspace", env: {}, fs,
      stdin: toByteSource(""), signal: controller.signal,
      memoryBudget: { reserve(bytes) {
        if (outcome === "memory limit" && live > 0) throw new FsError("ENOMEM");
        live += bytes;
        peak = Math.max(peak, live);
        if (outcome === "abort") controller.abort(reason);
        return () => { live -= bytes; };
      } },
      inputBudget: { maxBytes: outcome === "input limit" ? 3 : Infinity, check(bytes) {
        inputBytes += bytes;
        if (outcome === "input limit") throw new FsError("EFBIG");
      } },
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
    });
    if (outcome === "abort") await assert.rejects(async () => result, error => error === reason);
    else {
      assert.equal((await result).exitCode, outcome === "complete" || outcome === "quiet" ? 0 : 2);
      if (outcome === "complete" || outcome === "quiet") {
        assert.equal(Buffer.concat(stderr).toString(), "");
        assert.ok(inputBytes >= 4);
      } else assert.ok(Buffer.concat(stderr).length > 0);
    }
    assert.ok(peak > 0);
    assert.equal(live, 0, "directory memory is released on every exit");
    if (outcome === "provider error") assert.equal(Buffer.concat(stdout).toString(), "./plain:hit\n");
  });
}

test("byte traversal keeps Unicode names distinct and applies recursive filters", async t => {
  const fs = await fixture();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/workspace/é�", Buffer.from("hit\n"));
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await createGrepCommand().execute({
    command: "grep", args: ["-rlZ", "--exclude-dir=d?", "--exclude=plain", "hit", "."], cwd: "/workspace", env: {}, fs,
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
  });
  assert.equal(result.exitCode, 0);
  assert.equal(Buffer.concat(stderr).toString(), "");
  assert.deepEqual(Buffer.concat(stdout), Buffer.from("./é�\0"));
});
