import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, shellValueFromBytes, toByteSource } from "safe-bash-contracts";
import { compileFindFormat, FindFormatBudget } from "./find-format.js";
import { createFindCommand } from "./index.js";

// GNU findutils 4.9.0 preserves the entire unknown directive literally and warns.
for (const matches of [false, true]) {
  test(`printf unknown directive beside %% and %p warns once, matches=${matches}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/a", new Uint8Array());
    await writeFuseFile(fs, "/b", new Uint8Array());
    const lookup = t.mock.method(fs, "lookup");
    let stdout = "", stderr = "";
    const result = await createFindCommand().execute({
      command: "find", args: ["/a", "/b", ...(matches ? [] : ["-false"]), "-printf", "%q%%%p"],
      cwd: "/", env: {}, fs, stdin: toByteSource(""), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += Buffer.from(bytes).toString(); } },
      stderr: { async write(bytes) {
        assert.equal(lookup.mock.callCount(), 0, "warning precedes traversal");
        stderr += Buffer.from(bytes).toString();
      } },
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stdout, matches ? "%q%/a%q%/b" : "");
    assert.equal(stderr, "find: warning: unrecognized format directive `%q'\n");
  });
}

for (const outcome of ["warning failure", "output failure", "cancel"] as const) {
  test(`unknown directive releases compiled storage after ${outcome}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const controller = new AbortController();
    const reason = new Error(outcome);
    let live = 0, warnings = 0, writes = 0;
    await assert.rejects(async () => {
      using budget = new FindFormatBudget({
        command: "find", args: [], cwd: "/", env: {}, fs,
        stdin: toByteSource(""), signal: controller.signal,
        memoryBudget: { reserve(bytes) { live += bytes; return () => { live -= bytes; }; } },
        stdout: { async write(bytes) {
          assert.ok(bytes.length <= 4096);
          writes++;
          throw reason;
        } },
        stderr: { async write(bytes) {
          assert.ok(bytes.length <= 4096);
          assert.ok(live > bytes.length);
          warnings++;
          if (outcome === "warning failure") throw reason;
          if (outcome === "cancel") controller.abort(reason);
        } },
      });
      const format = await compileFindFormat("%10q%2147483647p", budget);
      await format({ display: "/a", root: "/a", relative: "", depth: 0 });
    }, error => error === reason);
    assert.equal(warnings, 1);
    assert.equal(writes, outcome === "output failure" ? 1 : 0);
    assert.equal(live, 0);
  });
}

// Unknown directive characters consume no field padding, including punctuation.
test("fprintf keeps unknown directive bytes and warns for each occurrence", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  let stderr = "";
  const result = await createFindCommand().execute({
    command: "find", args: ["/", "-maxdepth", "0", "-fprintf", "/out", "%Q|%1.2.3p|%*p|%.-1p|%2147483647q|%10q|%-8.2Q"],
    cwd: "/", env: {}, fs, stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write() { assert.fail("fprintf must write to its file"); } },
    stderr: { async write(bytes) { stderr += Buffer.from(bytes).toString(); } },
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString(), "%Q|%1.2.3p|%*p|%.-1p|%2147483647q|%10q|%-8.2Q");
  assert.equal(stderr, ["Q", ".", "*", "-", "q", "q", "Q"].map(directive =>
    `find: warning: unrecognized format directive \`%${directive}'\n`).join(""));
});

test("printf preserves original bytes around and inside unknown directives", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const literal = Buffer.concat([Buffer.from([254]), Buffer.from("%10q|%-8.2"), Buffer.from([255])]);
  const values = createCommandArguments(["/", "-maxdepth", "0", "-printf",
    shellValueFromBytes(Buffer.concat([literal, Buffer.from("%%%p")]))]);
  const stdout: Uint8Array[] = [];
  let stderr = "";
  const result = await createFindCommand().execute({
    command: "find", args: values.args, argumentValues: values, cwd: "/", env: {}, fs,
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout.push(bytes); } },
    stderr: { async write(bytes) { stderr += Buffer.from(bytes).toString(); } },
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(Buffer.concat(stdout), Buffer.concat([literal, Buffer.from("%/")]));
  assert.equal(stderr, "find: warning: unrecognized format directive `%q'\nfind: warning: unrecognized format directive `%ÿ'\n");
});

for (const directive of ["(", "{", "["]) {
  test(`reserved directive %${directive} remains an error`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    let stdout = "", stderr = "";
    const result = await createFindCommand().execute({
      command: "find", args: ["/", "-maxdepth", "0", "-printf", `%10${directive}`],
      cwd: "/", env: {}, fs, stdin: toByteSource(""), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += Buffer.from(bytes).toString(); } },
      stderr: { async write(bytes) { stderr += Buffer.from(bytes).toString(); } },
    });
    assert.equal(result.exitCode, 2);
    assert.equal(stdout, "");
    assert.equal(stderr, "find: unsupported printf format directive or modifier\n");
  });
}
