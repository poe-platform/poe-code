import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {readFile} from "node:fs/promises";
import {RustWasmBash} from "./index.js";
const {cases} = JSON.parse(await readFile(new URL("../../safe-bash-command-yq/src/regex-repeat-cases.json", import.meta.url), "utf8"));

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} yq matches native repetition syntax`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
  try {
    // Matching nested boundary counts needs more work than the default budget.
    if (runtime === "Rust") shell.setLimits({maxLoopIterations: 10_000_000});
    for (const item of cases) {
      const args = item.args.map(arg => `'${arg.replaceAll("'", "'\\''")}'`).join(" ");
      const result = await shell.exec(`yq ${args}`, {stdin: item.input});
      assert.deepEqual([result.exitCode, result.stdout], [item.exitCode, item.stdout], item.name);
      if ("stderr" in item) assert.equal(result.stderr, item.stderr, item.name);
      else if (item.exitCode) assert.match(result.stderr, /^Error: /u, item.name);
      else assert.equal(result.stderr, "", item.name);
    }
    const controller = new AbortController();
    const reason = new Error("cancel yq repetition");
    controller.abort(reason);
    await assert.rejects(shell.exec(`yq 'match("a{1,1000}")'`, {stdin: '"aaa"', signal: controller.signal}), error => error === reason);
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});


test("Rust yq counted repetitions retain budgets and other dialects", async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    for (const [command, stdout] of [
      [`jq -nr '"a" | test("a{1001}")'`, "false\n"],
      ["sed -En '/a{1001}/p'", ""],
      ["awk '/a{1001}/ { print }'", ""],
    ]) {
      const result = await shell.exec(command, {stdin: "a\n"});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, stdout, ""]);
    }
    const rg = await shell.exec("rg 'a{1001}'", {stdin: "a\n"});
    assert.equal(rg.exitCode, 2);
    assert.match(rg.stderr, /repetition bounds/u);
    const bounded = await shell.exec(`yq 'match("a{1,1000}")'`, {stdin: "a".repeat(1000), limits: {maxLoopIterations: 100}});
    assert.notEqual(bounded.exitCode, 0);
    assert.equal(bounded.stdout, "");
    assert.match(bounded.stderr, /maxSteps/u);
    assert.equal(shell._companion, null);
  } finally { await shell.dispose(); }
});
