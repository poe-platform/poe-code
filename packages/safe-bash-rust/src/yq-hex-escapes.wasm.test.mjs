import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {readFile} from "node:fs/promises";
import {RustWasmBash} from "./index.js";
const cases = JSON.parse(await readFile(new URL("../../safe-bash-command-yq/src/hex-escape-cases.json", import.meta.url), "utf8"));

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} yq matches native hex escapes`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
  try {
    for (const item of cases) {
      const args = item.args.map(arg => `'${arg.replaceAll("'", "'\\''")}'`).join(" ");
      const result = await shell.exec(`yq ${args}`, {stdin: item.input});
      assert.deepEqual([result.exitCode, result.stdout], [item.exitCode, item.stdout], item.name);
      if ("stderr" in item) assert.equal(result.stderr, item.stderr, item.name);
      else if (item.exitCode) assert.match(result.stderr, /^Error: /u, item.name);
      else assert.equal(result.stderr, "", item.name);
    }
    const controller = new AbortController();
    const reason = new Error("cancel hex match");
    controller.abort(reason);
    const args = cases[0].args.map(arg => `'${arg}'`).join(" ");
    await assert.rejects(shell.exec(`yq ${args}`, {stdin: cases[0].input, signal: controller.signal}), error => error === reason);
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});

test("Rust yq hex escape budgets", async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    for (const [expression, input, limits, diagnostic] of [
      ['match("(?P<x>\\\\x{61})"; "g")', "a".repeat(100), {maxLoopIterations: 100}, /maxSteps/u],
      ['[match("(?P<x>\\\\x{61})"; "g")]', "a".repeat(20), {maxMemoryBytes: 4096}, /maxMemoryBytes/u],
      ['match("(?P<x>\\\\x{61}+)+b")', "a".repeat(20), {maxLoopIterations: 10000}, /maxSteps/u],
    ]) {
      const result = await shell.exec(`yq '${expression}'`, {stdin: input, limits});
      assert.notEqual(result.exitCode, 0);
      assert.equal(result.stdout, "");
      assert.match(result.stderr, diagnostic);
    }
    assert.equal(shell._companion, null);
  } finally { await shell.dispose(); }
});
