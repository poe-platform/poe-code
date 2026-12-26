import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, setattrFusePath } from "@poe-code/safe-fs";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { createLsCommand } from "./index.js";

for (const outcome of ["success", "denied", "undefined denial", "output failure", "cancelled", "format error"] as const) {
  test(`ls retains and retires timestamp storage on ${outcome}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/a", new Uint8Array());
    await setattrFusePath(fs, "/a", { mtimeNs: 0n });
    const controller = new AbortController();
    const denied = outcome === "denied" || outcome === "undefined denial";
    const reason = outcome === "undefined denial" ? undefined : { outcome };
    let live = 0, calls = 0, stdout = "";
    const context: CommandContext = {
      command: "ls", args: ["--show-control-chars", "-l", "--time-style=+é🙂%Y" + (outcome === "format error" ? "%EQ" : ""), "a"],
      fs, cwd: "/", env: { TZ: "UTC" }, stdin: toByteSource(""), signal: controller.signal,
      memoryBudget: { reserve(bytes) {
        calls++;
        if (denied) throw reason;
        live += bytes;
        let released = false;
        return () => { assert.equal(released, false); released = true; live -= bytes; };
      } },
      stdout: { async write(bytes) {
        stdout += Buffer.from(bytes).toString();
        assert.ok(live >= "é🙂1970\n".length * 2);
        await Promise.resolve();
        assert.ok(live >= "é🙂1970\n".length * 2);
        if (outcome === "output failure") throw reason;
        if (outcome === "cancelled") controller.abort(reason);
      } },
      stderr: { async write() { assert.equal(denied, false, "admission denial bypasses diagnostics"); assert.ok(live > 0, "operand storage remains live during diagnostics"); } },
    };
    const execute = async () => createLsCommand().execute(context);
    if (outcome === "success") {
      assert.equal((await execute()).exitCode, 0);
      assert.equal(stdout, "-rw-rw-rw- 1 0 0 0 é🙂1970 a\n");
    } else if ((outcome === "format error" || outcome === "output failure")) assert.notEqual((await execute()).exitCode, 0);
    else await assert.rejects(execute, error => error === reason);
    assert.ok(calls > 0);
    if (denied || outcome === "format error") assert.equal(stdout, "");
    assert.equal(live, 0);
    assert.equal(controller.signal.aborted, outcome === "cancelled", "the caller owns its signal");
  });
}
