import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell, agentCommands } from "../../src/index.js";
import { fixture } from "../commands/helpers.js";

test("shell compression honors configured codecs through synchronous fallback", async t => {
  const fs = await fixture({ input: "a".repeat(100) });
  const shell = new Shell({ fs, cwd: "/work" }).use(agentCommands());
  t.after(() => shell.dispose());
  const encoded = await shell.exec("zstd -c --no-check < input");
  assert.equal(encoded.exitCode, 0, encoded.stderr);
  assert.equal(encoded.stderr, "");
  assert.equal(encoded.stdoutBytes[4]! & 4, 0);
  const decoded = await shell.exec("zstd -dc", { stdin: encoded.stdoutBytes });
  assert.equal(decoded.exitCode, 0, decoded.stderr);
  assert.equal(decoded.stdout, "a".repeat(100));
  for (const command of ["zstd -c --stream-size=1", "xz -c --memlimit-compress=1"]) {
    const failed = await shell.exec(`${command} < input`);
    assert.notEqual(failed.exitCode, 0);
    assert.notEqual(failed.stderr, "");
  }
  assert.equal(Buffer.from(await readFuseFile(fs, "/work/input")).toString(), "a".repeat(100));
});
