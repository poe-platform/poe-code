import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, FsError, toByteSource } from "safe-bash-contracts";
import { createMktempCommand } from "./index.js";

// The recorded cancellation cases leave one object behind, unlike ordinary EPIPE.
for (const directory of [false, true]) for (const pending of [false, true]) {
  test(`mktemp removes its object after output cancellation (directory=${directory}, pending=${pending})`, { timeout: 3000 }, async () => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/audit");
    const controller = new AbortController();
    const reason = new Error("cancel pathname output");
    const values = createCommandArguments([...(directory ? ["-d"] : []), "/audit/abc.XXX"]);
    let attempted = "", stderr = "";
    await assert.rejects(async () => createMktempCommand().execute({
      command: "mktemp", args: values.args, argumentValues: values, cwd: "/", env: {}, fs,
      stdin: toByteSource(""), signal: controller.signal,
      stdout: { write(bytes) {
        attempted = new TextDecoder().decode(bytes);
        if (pending) {
          setTimeout(() => controller.abort(reason), 10);
          return new Promise<void>(() => {});
        }
        controller.abort(reason);
        throw new FsError("EPIPE");
      } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    }), error => error === reason);
    assert.match(attempted, /^\/audit\/abc\.[A-Za-z0-9]{3}\n$/);
    assert.equal(stderr, "");
    assert.deepEqual(await readFuseDirectory(fs, "/audit", { signal: new AbortController().signal }), []);
  });
}

for (const directory of [false, true]) {
  test(`mktemp bounds cleanup even when the filesystem ignores cancellation (directory=${directory})`, { timeout: 3000 }, async () => {
    const owner = createMemoryFuseFileSystem();
    await mkdirFusePath(owner, "/audit");
    let cleanupSignal: AbortSignal | undefined;
    let rejectCleanup: ((reason: unknown) => void) | undefined;
    const fs = new Proxy(owner, { get(target, key) {
      if (key === (directory ? "rmdir" : "unlink")) return (_parent: unknown, _name: unknown, options: { signal: AbortSignal }) => {
        cleanupSignal = options.signal;
        assert.equal(cleanupSignal.aborted, false);
        return new Promise<void>((_resolve, reject) => { rejectCleanup = reject; });
      };
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    } });
    const controller = new AbortController();
    const reason = new Error("cancel pathname output");
    const values = createCommandArguments([...(directory ? ["-d"] : []), "/audit/abc.XXX"]);
    try {
      await assert.rejects(async () => createMktempCommand().execute({
        command: "mktemp", args: values.args, argumentValues: values, cwd: "/", env: {}, fs,
        stdin: toByteSource(""), signal: controller.signal,
        stdout: { async write() { controller.abort(reason); throw new FsError("EPIPE"); } },
        stderr: { async write() { assert.fail("cancellation must preserve its reason"); } },
      }), error => error === reason);
      assert.ok(cleanupSignal, "cleanup must reach the filesystem");
      assert.equal(cleanupSignal.aborted, true, "cleanup must be cancelled at its deadline");
    } finally {
      rejectCleanup?.(new Error("late cleanup failure"));
    }
  });
}

for (const dryRun of [false, true]) {
  test(`mktemp cancellation preserves foreign objects (dryRun=${dryRun})`, async () => {
    const fs = createMemoryFuseFileSystem();
    const controller = new AbortController();
    const reason = new Error("cancel pathname output");
    const values = createCommandArguments([dryRun ? "-u" : "-d", "/abc.XXX"]);
    let foreignPath = "";
    await assert.rejects(async () => createMktempCommand().execute({
      command: "mktemp", args: values.args, argumentValues: values, cwd: "/", env: {}, fs,
      stdin: toByteSource(""), signal: controller.signal,
      stdout: { async write(bytes) {
        const path = new TextDecoder().decode(bytes).trim();
        if (!dryRun) assert.equal((await statFusePath(fs, path)).type, "directory");
        foreignPath = dryRun ? path : `${path}/foreign`;
        await writeFuseFile(fs, foreignPath, new TextEncoder().encode("keep"));
        controller.abort(reason);
        throw new FsError("EPIPE");
      } },
      stderr: { async write() { assert.fail("cancellation must preserve its reason"); } },
    }), error => error === reason);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, foreignPath)), "keep");
  });
}
