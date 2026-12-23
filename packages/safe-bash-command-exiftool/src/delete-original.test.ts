import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { mkdirFusePath, readFuseDirectory, readFuseFile, removeFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type { CommandContext } from "safe-bash-contracts/command";
import { createExiftoolCommand, evalSyncExiftool, type ExiftoolCommandOptions } from "./command.js";
import { createExiftoolArguments } from "./sdk.js";
import recorded from "./fixtures/delete-original.json" with { type: "json" };

async function setup(sample = recorded.cases[0]!, options?: ExiftoolCommandOptions) {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  for (const [name, hex] of Object.entries(sample.files)) await writeFuseFile(fs, "/work/" + name, Buffer.from(hex!, "hex"));
  await writeFuseFile(fs, "/work/other.jpg_original", new Uint8Array([1, 2, 3]));
  let stdout = "", stderr = "";
  return { fs, get stdout() { return stdout; }, get stderr() { return stderr; },
    async run(args: readonly string[] = sample.args, controls: Partial<Pick<CommandContext, "signal" | "checkBudget" | "memoryBudget">> = {}) {
      const result = await createExiftoolCommand(options).execute({
        command: "exiftool", args, fs, cwd: "/work", env: {}, signal: new AbortController().signal, ...controls,
        stdin: { [Symbol.asyncIterator]() { throw new Error("Unexpected stdin read"); } },
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      return { ...result, stdout, stderr };
    },
    async files() {
      const files: Record<string, string> = {};
      for (const entry of await readFuseDirectory(fs, "/work")) {
        const name = new TextDecoder().decode(entry.name);
        files[name] = Buffer.from(await readFuseFile(fs, "/work/" + name)).toString("hex");
      }
      return files;
    },
  };
}

for (const sample of recorded.cases) test(sample.name + " matches recorded output and preserves all other files", async () => {
  const invocation = await setup(sample, { limits: { maxInputBytes: 0 } });
  const open = invocation.fs.open.bind(invocation.fs);
  invocation.fs.open = async () => { throw new Error("Deletion must not read image or backup bytes"); };
  assert.deepEqual(await invocation.run(), sample.expected);
  invocation.fs.open = open;
  assert.deepEqual(await invocation.files(), { ...sample.outputs, "other.jpg_original": "010203" });
});

test("budget refusal leaves the backup and image intact", async () => {
  for (const limits of [{ maxOutputBytes: recorded.cases[0]!.expected.stdout.length - 1 }, { maxWork: 0 }, { maxRetainedBytes: 0 }]) {
    const invocation = await setup(recorded.cases[0], { limits });
    await assert.rejects(invocation.run(), /budget exceeded/);
    assert.equal(invocation.stdout, "");
    assert.deepEqual(await invocation.files(), { ...recorded.cases[0]!.files, "other.jpg_original": "010203" });
  }
});

test("the exact summary output allowance succeeds", async () => {
  const sample = recorded.cases[0]!;
  const invocation = await setup(sample, { limits: { maxOutputBytes: sample.expected.stdout.length } });
  assert.deepEqual(await invocation.run(), sample.expected);
});

test("SDK deletion resolves literal paths and the sync shortcut defers without reading", async () => {
  const args = createExiftoolArguments({ files: ["./image.jpg"], deleteOriginal: true }, { signal: new AbortController().signal }).args;
  assert.deepEqual(await (await setup()).run(args), recorded.cases[0]!.expected);
  assert.equal(evalSyncExiftool(undefined, args, () => { throw new Error("Unexpected synchronous read"); }), undefined);
});

test("interactive deletion, stdin and write combinations are refused before changing files", async () => {
  for (const args of [["-delete_original!", "-restore_original", "image.jpg"], ["-delete_original", "image.jpg"], ["-delete_original!", "-"], ["-delete_original!", "-Artist=Changed", "image.jpg"]]) {
    const invocation = await setup();
    assert.equal((await invocation.run(args)).exitCode, 1);
    assert.deepEqual(await invocation.files(), { ...recorded.cases[0]!.files, "other.jpg_original": "010203" });
  }
});

test("a symlink backup is refused without following its target", async () => {
  const invocation = await setup(recorded.cases[1]);
  await symlinkFusePath(invocation.fs, "/work/other.jpg_original", "/work/image.jpg_original");
  await assert.rejects(invocation.run(), /regular VFS backups/);
  assert.deepEqual(await readFuseFile(invocation.fs, "/work/other.jpg_original"), new Uint8Array([1, 2, 3]));
});

test("conditional deletion preserves a backup replaced after admission", async () => {
  const invocation = await setup();
  const unlink = invocation.fs.unlink!.bind(invocation.fs);
  invocation.fs.unlink = async (parent, name, options) => {
    invocation.fs.unlink = unlink;
    await removeFusePath(invocation.fs, "/work/image.jpg_original");
    await writeFuseFile(invocation.fs, "/work/image.jpg_original", new Uint8Array([9]));
    return unlink(parent, name, options);
  };
  await assert.rejects(invocation.run(), { code: "EAGAIN" });
  assert.deepEqual(await readFuseFile(invocation.fs, "/work/image.jpg_original"), new Uint8Array([9]));
  assert.equal(invocation.stdout, "");
});

test("owner refusal and cancellation after backup lookup precede deletion and release reservations", async () => {
  for (const refusal of ["memory", "work", "cancel"]) {
    const invocation = await setup();
    const controller = new AbortController();
    const reason = new Error("refuse deletion");
    let foundBackup = false, live = 0;
    const lookup = invocation.fs.lookup.bind(invocation.fs);
    invocation.fs.lookup = async (...args) => {
      const entry = await lookup(...args);
      if (new TextDecoder().decode(args[1]) === "image.jpg_original") foundBackup = true;
      return entry;
    };
    await assert.rejects(invocation.run(undefined, {
      signal: controller.signal,
      checkBudget() {
        if (!foundBackup) return;
        if (refusal === "work") throw reason;
        if (refusal === "cancel") controller.abort(reason);
      },
      memoryBudget: { reserve(bytes) {
        if (foundBackup && refusal === "memory") throw reason;
        live += bytes;
        return () => { live -= bytes; };
      } },
    }), error => error === reason);
    assert.equal(live, 0);
    assert.equal(invocation.stdout, "");
    assert.deepEqual(await invocation.files(), { ...recorded.cases[0]!.files, "other.jpg_original": "010203" });
  }
});
