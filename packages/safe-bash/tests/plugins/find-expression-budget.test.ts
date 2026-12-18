import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createFindCommand } from "../../src/commands/find/index.js";

test("bundled find admits expressions before filesystem access", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const reason = new Error("expression memory denied");
  const getattr = t.mock.method(fs, "getattr", async () => { assert.fail("filesystem work after denial"); });
  await assert.rejects(async () => createFindCommand().execute({
    command: "find", args: ["/", "-maxdepth", "0", "-true"], cwd: "/", env: {}, fs,
    signal: new AbortController().signal,
    memoryBudget: { reserve() { throw reason; } },
    stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write() { assert.fail("output after denial"); } },
    stderr: { async write() { assert.fail("diagnostic after denial"); } },
  }), error => error === reason);
  assert.equal(getattr.mock.callCount(), 0);
});

test("bundled find evaluates deep expressions and retires their memory", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  let live = 0, output = "";
  const result = await createFindCommand().execute({
    command: "find", args: ["/", "-maxdepth", "0", ...Array<string>(12000).fill("!"), "-true"],
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    memoryBudget: { reserve(bytes) { live += bytes; return () => { live -= bytes; }; } },
    stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write(bytes) { assert.ok(live > 0); output += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } },
  });
  assert.equal(result.exitCode, 0);
  assert.equal(output, "/\n");
  assert.equal(live, 0);
});
