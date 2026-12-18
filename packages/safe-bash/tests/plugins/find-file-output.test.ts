import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { findCommands } from "../../src/commands/find/index.js";
import { fixture } from "../commands/helpers.js";

test("bundled find streams file actions without implicit stdout", async t => {
  const fs = await fixture({ "line\nbreak": "contents", output: "sentinel" });
  const shell = new Shell({ fs, cwd: "/work" }).use(findCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("find 'line\nbreak' -fprint output -fprint0 output -fprintf output '[%p]\\000'");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  assert.deepEqual(await readFuseFile(fs, "/work/output"), new Uint8Array(Buffer.from("line\nbreak\nline\nbreak\0[line\nbreak]\0")));
  const empty = await shell.exec("find . -false -fprint output");
  assert.equal(empty.exitCode, 0, empty.stderr);
  assert.equal(empty.stdout, "");
  assert.equal((await readFuseFile(fs, "/work/output")).length, 0);
});
