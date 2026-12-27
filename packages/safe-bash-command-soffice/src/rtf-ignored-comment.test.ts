import assert from "node:assert/strict";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {runSofficeFileCli} from "./index.js";

for (const mode of ["success", "parse-cancel", "input-limit", "output-limit"] as const)
it(`retains long plain RTF comments and their cancellation checkpoints (${mode})`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error(mode);
  t.after(() => fs.destroy());
  const bytes = new TextEncoder().encode("{\\rtf1 before{\\*\\comment " + "ignored ".repeat(16384) + String.raw`{nested\{brace\}\\}tail}after\par }`);
  await writeFuseFile(fs, "/input.rtf", bytes);
  let parserTurn = false, stdout = "";
  const operation = runSofficeFileCli(["--cat", "/input.rtf"], {filesystem: fs, signal: controller.signal,
    inputBudget: {check(count) {
      if (mode !== "input-limit" && count === bytes.length) setImmediate(() => {
        parserTurn = true;
        if (mode === "parse-cancel") controller.abort(reason);
      });
    }},
    limits: {maxInputBytes: mode === "input-limit" ? bytes.length - 1 : bytes.length, maxOutputBytes: mode === "output-limit" ? 11 : 12},
    stdout: {async write(chunk) {stdout += new TextDecoder().decode(chunk);}},
    stderr: {async write() {assert.fail("Unexpected diagnostic");}}});
  if (mode === "success") {assert.equal((await operation).exitCode, 0); assert.equal(stdout, "beforeafter\n");}
  else {
    await assert.rejects(operation, error => mode === "parse-cancel" ? error === reason : error instanceof RangeError);
    assert.equal(stdout, "");
  }
  if (mode !== "input-limit") assert.ok(parserTurn, "Plain comments must keep cooperative parser checkpoints");
  assert.deepEqual(await readFuseFile(fs, "/input.rtf"), bytes);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), ["input.rtf"]);
});
