import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, shellValueFromBytes, toByteSource } from "safe-bash-contracts";
import { compileFindFormat, FindFormatBudget } from "./find-format.js";
import { createFindCommand } from "./index.js";

// GNU findutils 4.9.0, Escapes: unknown escapes retain both bytes and warn.
for (const matches of [false, true]) {
  test(`printf warns once before traversal and preserves mixed escape bytes, matches=${matches}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/a", new Uint8Array());
    await writeFuseFile(fs, "/b", new Uint8Array());
    const lookup = t.mock.method(fs, "lookup");
    const format = shellValueFromBytes(Buffer.concat([Buffer.from("\\q\\n\\101"), Buffer.from([255])]));
    const values = createCommandArguments(["/a", "/b", ...(matches ? [] : ["-false"]), "-printf", format]);
    const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
    const result = await createFindCommand().execute({
      command: "find", args: values.args, argumentValues: values, cwd: "/", env: {}, fs,
      stdin: toByteSource(""), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout.push(bytes); } },
      stderr: { async write(bytes) {
        assert.equal(lookup.mock.callCount(), 0, "warning precedes traversal");
        stderr.push(bytes);
      } },
    });
    assert.equal(result.exitCode, 0);
    const expected = Buffer.from([92, 113, 10, 65, 255]);
    assert.deepEqual(Buffer.concat(stdout), matches ? Buffer.concat([expected, expected]) : Buffer.alloc(0));
    assert.equal(Buffer.concat(stderr).toString(), "find: warning: unrecognized escape `\\q'\n");
  });
}

test("fprintf preserves unknown escapes in its file and warns on stderr", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  let stderr = "";
  const result = await createFindCommand().execute({
    command: "find", args: ["/", "-maxdepth", "0", "-fprintf", "/out", "\\q\\n"], cwd: "/", env: {}, fs,
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write() { assert.fail("fprintf must write to its file"); } },
    stderr: { async write(bytes) { stderr += Buffer.from(bytes).toString(); } },
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString(), "\\q\n");
  assert.equal(stderr, "find: warning: unrecognized escape `\\q'\n");
});

for (const outcome of ["sink failure", "cancel"] as const) {
  test(`unknown escape warning releases compiled storage after ${outcome}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const controller = new AbortController();
    const reason = new Error(outcome);
    let live = 0, warnings = 0;
    await assert.rejects(async () => {
      using budget = new FindFormatBudget({
        command: "find", args: [], cwd: "/", env: {}, fs,
        stdin: toByteSource(""), signal: controller.signal,
        memoryBudget: { reserve(bytes) { live += bytes; return () => { live -= bytes; }; } },
        stdout: { async write() { assert.fail("compilation must not write stdout"); } },
        stderr: { async write(bytes) {
          assert.ok(bytes.length <= 4096);
          assert.ok(live > bytes.length);
          warnings++;
          if (outcome === "sink failure") throw reason;
          controller.abort(reason);
        } },
      });
      await compileFindFormat("prefix%p\\q", budget);
    }, error => error === reason);
    assert.equal(warnings, 1);
    assert.equal(live, 0);
  });
}
