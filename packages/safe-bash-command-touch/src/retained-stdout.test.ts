import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { openFuseFile, removeFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, FsError, toByteSource } from "safe-bash-contracts";
import { createTouchCommand } from "./index.js";

for (const denied of [false, true]) test(`touch uses retained stdout metadata${denied ? " without falling back after failure" : " after unlink"}`, async t => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/target", new TextEncoder().encode("retained"));
  const held = await openFuseFile(fs, "/target", { flag: "a" });
  t.after(async () => { await held.release(); await fs.destroy(); });
  await removeFusePath(fs, "/target");
  const values = createCommandArguments(["-a", "-d", "@0", "-"]);
  const signal = new AbortController().signal;
  let diagnostic = "", updates = 0;
  const result = await createTouchCommand().execute({
    command: "touch", args: values.args, argumentValues: values, cwd: "/", env: {}, fs,
    stdin: toByteSource(""), stdout: { async write() { assert.fail("unexpected output"); } },
    stdoutFile: { path: "/target", async setattr(changes, options) {
      updates++;
      assert.deepEqual(changes, { atimeNs: 0n });
      assert.equal(options?.signal, signal);
      if (denied) throw new FsError("EACCES", { syscall: "setattr" });
      return fs.setattr!(held.ino, changes, held.fh, options);
    } },
    stderr: { async write(bytes) { diagnostic += new TextDecoder().decode(bytes); } }, signal,
  });
  assert.equal(updates, 1);
  assert.equal(result.exitCode, denied ? 1 : 0);
  if (denied) assert.match(diagnostic, /^touch: EACCES:/);
  else {
    assert.equal(diagnostic, "");
    assert.equal((await fs.getattr(held.ino, held.fh)).atimeNs, 0n);
  }
  await assert.rejects(statFusePath(fs, "/-"), { code: "ENOENT" });
});
