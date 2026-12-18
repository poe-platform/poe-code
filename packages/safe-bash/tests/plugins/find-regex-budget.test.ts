import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "../../src/contracts/index.js";
import { createFindCommand } from "../../src/commands/find/index.js";

for (const denied of [false, true]) test(`bundled find bounds whole-path regex matching: denied=${denied}`, async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await mkdirFusePath(fs, "/aaa");
  const reason = new Error("regex work exhausted");
  let matching = false, checks = 0, held = 0, stdout = "";
  const lookup = fs.lookup.bind(fs);
  t.mock.method(fs, "lookup", async (...args: Parameters<typeof lookup>) => {
    const entry = await lookup(...args);
    matching = true;
    return entry;
  });
  const execution = async () => createFindCommand().execute({
    command: "find", args: ["/aaa", "-maxdepth", "0", "-regextype", "posix-extended", "-regex", "/(a+)+$", "-print"], cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: toByteSource(""),
    checkBudget() { if (matching && ++checks === 8 && denied) throw reason; },
    memoryBudget: { reserve(bytes) { held += bytes; return () => { held -= bytes; }; } },
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write() { assert.fail("unexpected diagnostic"); } },
  });
  if (denied) await assert.rejects(execution, error => error === reason);
  else assert.equal((await execution()).exitCode, 0);
  assert.ok(checks >= 8, "matching must check the caller budget inside the engine");
  assert.equal(stdout, denied ? "" : "/aaa\n");
  assert.equal(held, 0);
});
