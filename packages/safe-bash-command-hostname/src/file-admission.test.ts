import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createBytePipe, type CommandContext } from "safe-bash-contracts";
import { FsError } from "safe-bash-contracts/errors";
import { createHostnameCommand } from "./index.js";

async function fixture(path: string, content: string) {
  const memory = createMemoryFuseFileSystem();
  await mkdirFusePath(memory, "/etc");
  await writeFuseFile(memory, path, new TextEncoder().encode(content));
  const counts = { reads: 0, opens: 0, releases: 0, lookups: 0, forgets: 0 };
  const fs: CommandContext["fs"] = {
    ...memory,
    async lookup(...args) {
      const entry = await memory.lookup(...args);
      counts.lookups++;
      return entry;
    },
    async forget(...args) {
      counts.forgets += args[1];
      await memory.forget(...args);
    },
    async open(...args) {
      const handle = await memory.open(...args);
      counts.opens++;
      return handle;
    },
    async openSnapshot(...args) {
      const handle = await memory.openSnapshot!(...args);
      counts.opens++;
      return handle;
    },
    async read(...args) {
      counts.reads++;
      return memory.read(...args);
    },
    async release(...args) {
      counts.releases++;
      await memory.release(...args);
    },
    async mkdir() { throw new FsError("EROFS"); },
    async create() { throw new FsError("EROFS"); },
  };
  return { fs, counts };
}

async function run(fs: CommandContext["fs"], args: string[], maxFileBytes: number, signal = new AbortController().signal) {
  let stdout = "", stderr = "";
  const result = await createHostnameCommand({ allowSet: true, limits: { maxFileBytes } }).execute({
    command: "hostname", args, fs, cwd: "/", env: {}, signal,
    stdin: createBytePipe().readable,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

for (const { path, args, content, stdout, diagnostic } of [
  { path: "/etc/hostname", args: [], content: "abc", stdout: "abc\n", diagnostic: "hostname" },
  { path: "/name", args: ["-F", "/name"], content: "abc", stdout: "", diagnostic: "hostname" },
  { path: "/etc/hosts", args: ["-f"], content: "127.0.0.1 abc sandbox", stdout: "abc\n", diagnostic: "hosts" },
]) {
  test(`${path} rejects oversized input before reading and releases filesystem resources`, async () => {
    const { fs, counts } = await fixture(path, content);
    assert.deepEqual(await run(fs, args, content.length - 1), {
      exitCode: 1, stdout: "", stderr: `hostname: ${diagnostic} file exceeds size limit\n`,
    });
    assert.equal(counts.reads, 0);
    assert.equal(counts.opens, 1);
    assert.equal(counts.releases, counts.opens);
    assert.equal(counts.forgets, counts.lookups);
  });

  test(`${path} accepts the exact byte limit and Infinity`, async () => {
    for (const limit of [content.length, Infinity]) {
      const { fs, counts } = await fixture(path, content);
      assert.deepEqual(await run(fs, args, limit), { exitCode: 0, stdout, stderr: "" });
      assert.ok(counts.reads > 0);
      assert.equal(counts.releases, counts.opens);
      assert.equal(counts.forgets, counts.lookups);
    }
  });

  test(`${path} preserves cancellation before and during reads with cleanup`, async () => {
    for (const duringRead of [false, true]) {
      const { fs, counts } = await fixture(path, content);
      const controller = new AbortController();
      const reason = new Error("read cancelled");
      if (!duringRead) controller.abort(reason);
      const read = fs.read;
      fs.read = async (...args) => {
        const bytes = await read(...args);
        controller.abort(reason);
        return bytes;
      };
      await assert.rejects(run(fs, args, content.length, controller.signal), error => error === reason);
      assert.equal(counts.reads, duringRead ? 1 : 0);
      assert.equal(counts.opens, duringRead ? 1 : 0);
      assert.equal(counts.releases, counts.opens);
      assert.equal(counts.forgets, counts.lookups);
    }
  });

  test(`${path} does not swallow unrelated filesystem errors`, async () => {
    const { fs, counts } = await fixture(path, content);
    const error = new FsError("ENOSPC");
    fs.read = async () => { throw error; };
    await assert.rejects(run(fs, args, content.length), value => value === error);
    assert.equal(counts.releases, counts.opens);
    assert.equal(counts.forgets, counts.lookups);
  });
}
