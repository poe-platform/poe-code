import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, setattrFusePath } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createDateCommand } from "../../src/commands/date/index.js";
import { createLsCommand } from "../../src/commands/ls/index.js";

for (const [command, args, create] of [
  ["date", ["-d", "@0", "+é🙂%Y"], createDateCommand],
  ["ls", ["-l", "--time-style=+é🙂%Y", "a"], createLsCommand],
] as const) {
  for (const deny of [false, true]) test(`bundled ${command} forwards formatter memory ownership (deny=${deny})`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/a", new Uint8Array());
    await setattrFusePath(fs, "/a", { mtimeNs: 0n });
    const values = createCommandArguments(args);
    const reason = { denied: true };
    let live = 0, writes = 0, calls = 0;
    const execute = async () => create().execute({
      command, args: values.args, argumentValues: values, cwd: "/", env: { TZ: "UTC" },
      fs, stdin: toByteSource(""), signal: new AbortController().signal,
      memoryBudget: { reserve(bytes) {
        calls++;
        if (deny) throw reason;
        live += bytes;
        let released = false;
        return () => { assert.equal(released, false); released = true; live -= bytes; };
      } },
      stdout: { async write(bytes) {
        writes++;
        assert.ok(Buffer.from(bytes).toString().includes("é🙂1970"));
        assert.ok(live >= "é🙂1970\n".length * 2);
        await Promise.resolve();
        assert.ok(live >= "é🙂1970\n".length * 2);
      } },
      stderr: { async write() { assert.fail("formatter admission failures must propagate unchanged"); } },
    });
    if (deny) await assert.rejects(execute, error => error === reason);
    else assert.equal((await execute()).exitCode, 0);
    assert.equal(writes, deny ? 0 : 1);
    assert.ok(calls > 0);
    assert.equal(live, 0);
  });
}
