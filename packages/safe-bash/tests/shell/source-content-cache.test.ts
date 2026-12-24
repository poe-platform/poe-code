import assert from "node:assert/strict";
import test from "node:test";
import { FsError, renameFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { basicCommands } from "../../src/commands/basic.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { ShellLimitError } from "../../src/shell/types.js";

test("source validates fresh snapshots without retransferring unchanged content", async t => {
  const fs = createMemoryFuseFileSystem();
  const script = (tag: string) => new TextEncoder().encode(`((hits+=1)); mark=${tag}\n#${"a".repeat(262144)}\n`);
  const first = script("A"), second = script("B");
  await writeFuseFile(fs, "/job", first);
  const counts: Record<string, number> = {};
  let bytes = 0, retained = 0, opened = 0;
  const tracked = new Proxy(fs, { get(target, key, receiver) {
    const value = Reflect.get(target, key, receiver);
    if (typeof value !== "function") return value;
    return async (...args: unknown[]) => {
      counts[String(key)] = (counts[String(key)] ?? 0) + 1;
      if (key === "openSnapshot" && counts.openSnapshot === 101) await writeFuseFile(fs, "/job", second);
      const result = await Reflect.apply(value, target, args);
      if (key === "read") { assert.ok(result instanceof Uint8Array); bytes += result.byteLength; }
      if (key === "lookup") retained++;
      if (key === "forget") retained -= args[1] as number;
      if (key === "openSnapshot") opened++;
      if (key === "release") opened--;
      return result;
    };
  } });
  const shell = new Shell({ fs: tracked });
  shell.register(basicCommands().find(command => command.name === "echo")!);
  t.after(() => shell.dispose());
  const result = await shell.exec('hits=0; for i in {1..100}; do source /job; done; echo "$hits $mark"; source /job; echo "$hits $mark"');
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "100 A\n101 B\n");
  assert.equal(result.stderr, "");
  assert.equal(counts.lookup, 101);
  assert.equal(counts.access, 102);
  assert.equal(counts.openSnapshot, 101);
  assert.equal(counts.release, 101);
  assert.equal(opened, 0);
  assert.equal(retained, 0);
  assert.equal(bytes, first.byteLength + second.byteLength);
  assert.equal(counts.read, 12);

  // A later execution must acquire its own content, even with the same Shell.
  assert.equal((await shell.exec("source /job")).exitCode, 0);
  assert.equal(bytes, first.byteLength + 2 * second.byteLength);
});

for (const unsupported of ["revision", "comparison", "snapshot"] as const) {
  test(`source reads fresh bytes without ${unsupported} support`, async t => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/job", new TextEncoder().encode("return 7\n"));
    let reads = 0;
    const read = fs.read;
    fs.read = async (...args) => { reads++; return read(...args); };
    const getattr = fs.getattr;
    fs.getattr = async (ino, handle, options) => {
      if (unsupported === "comparison" && options?.expected) throw new FsError("ENOTSUP");
      const stat = await getattr(ino, handle, options);
      if (unsupported !== "revision") return stat;
      const { revision: ignoredRevision, ...unversioned } = stat;
      return unversioned;
    };
    if (unsupported === "snapshot") fs.openSnapshot = async () => { throw new FsError("ENOTSUP"); };
    const shell = new Shell({ fs });
    t.after(() => shell.dispose());
    const result = await shell.exec("source /job; source /job");
    assert.equal(result.exitCode, 7);
    assert.equal(result.stderr, "");
    assert.equal(reads, 4);
  });
}

test("source validates file replacement and retains only the last content", async t => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/job", new TextEncoder().encode("return 7\n"));
  await writeFuseFile(fs, "/replacement", new TextEncoder().encode("return 9\n"));
  await writeFuseFile(fs, "/other", new TextEncoder().encode("return 3\n"));
  const lookup = fs.lookup, read = fs.read;
  let jobs = 0, reads = 0;
  fs.lookup = async (parent, name, options) => {
    if (new TextDecoder().decode(name) === "job" && ++jobs === 2) await renameFusePath(fs, "/replacement", "/job");
    return lookup(parent, name, options);
  };
  fs.read = async (...args) => { reads++; return read(...args); };
  const shell = new Shell({ fs });
  shell.register(basicCommands().find(command => command.name === "echo")!);
  t.after(() => shell.dispose());
  const result = await shell.exec('source /job; echo $?; source /job; echo $?; source /other; source /job; echo $?');
  assert.equal(result.stdout, "7\n9\n9\n");
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
  assert.equal(reads, 8);
});

test("source does not retain content larger than one MiB", async t => {
  const fs = createMemoryFuseFileSystem();
  const bytes = new TextEncoder().encode(`#${"a".repeat(1024 * 1024)}\n`);
  await writeFuseFile(fs, "/job", bytes);
  const read = fs.read;
  let transferred = 0;
  fs.read = async (...args) => {
    const chunk = await read(...args);
    transferred += chunk.byteLength;
    return chunk;
  };
  const shell = new Shell({ fs });
  t.after(() => shell.dispose());
  const result = await shell.exec("source /job; source /job");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(transferred, 2 * bytes.byteLength);
});

test("source charges cached bytes on every invocation", async t => {
  const fs = createMemoryFuseFileSystem();
  const bytes = new TextEncoder().encode("return 7\n");
  await writeFuseFile(fs, "/job", bytes);
  const lookup = fs.lookup;
  // Path metadata can be stale; the cached payload still needs its own limit check.
  fs.lookup = async (...args) => {
    const entry = await lookup(...args);
    return { ...entry, attr: { ...entry.attr, size: 0n } };
  };
  const script = "source /job; source /job";
  const shell = new Shell({ fs });
  t.after(() => shell.dispose());
  const maxSourceBytes = Buffer.byteLength(script) + 2 * bytes.byteLength;
  assert.equal((await shell.exec(script, { limits: { maxSourceBytes } })).exitCode, 7);
  await assert.rejects(shell.exec(script, { limits: { maxSourceBytes: maxSourceBytes - 1 } }),
    error => error instanceof ShellLimitError && error.limit === "maxSourceBytes");
});

test("cached source is parsed with the current aliases and executed with current arguments", async t => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/job", new TextEncoder().encode('pick "$1"\n'));
  const read = fs.read;
  let reads = 0;
  fs.read = async (...args) => { reads++; return read(...args); };
  const shell = new Shell({ fs });
  shell.register(basicCommands().find(command => command.name === "echo")!);
  t.after(() => shell.dispose());
  const result = await shell.exec(`shopt -s expand_aliases
    alias pick='echo first'
    source /job one
    alias pick='echo second'
    source /job two`);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "first one\nsecond two\n");
  assert.equal(reads, 2);
});

for (const failure of ["comparison", "access", "cancel", "release"] as const) {
  test(`source releases handles and selections after cached ${failure} failure`, async t => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/job", new TextEncoder().encode("return 7\n"));
    const controller = new AbortController();
    const reason = new Error("cancel source validation");
    let opened = 0, retained = 0, validations = 0, accesses = 0;
    const tracked = new Proxy(fs, { get(target, key, receiver) {
      const value = Reflect.get(target, key, receiver);
      if (typeof value !== "function") return value;
      return async (...args: unknown[]) => {
        if (key === "access" && args[1] === 4 && ++accesses === 2 && failure === "access") throw new FsError("EACCES");
        if (key === "getattr" && (args[2] as { expected?: unknown } | undefined)?.expected) {
          validations++;
          if (failure === "comparison") throw new FsError("EIO");
          if (failure === "cancel") controller.abort(reason);
        }
        const result = await Reflect.apply(value, target, args);
        if (key === "lookup") retained++;
        if (key === "forget") retained -= args[1] as number;
        if (key === "openSnapshot") opened++;
        if (key === "release") {
          opened--;
          if (failure === "release" && validations > 0) throw new FsError("EIO");
        }
        return result;
      };
    } });
    const shell = new Shell({ fs: tracked });
    t.after(() => shell.dispose());
    const execution = shell.exec("source /job; source /job", { signal: controller.signal });
    if (failure === "cancel") await assert.rejects(execution, error => error === reason);
    else {
      const result = await execution;
      assert.equal(result.exitCode, 1);
      assert.notEqual(result.stderr, "");
    }
    assert.equal(validations, failure === "access" ? 0 : 1);
    assert.equal(opened, 0);
    assert.equal(retained, 0);
  });
}
