import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {readFile} from "node:fs/promises";
import {RustWasmBash} from "./index.js";
const {cases} = JSON.parse(await readFile(new URL("../../safe-bash-command-yq/src/test-regex-cases.json", import.meta.url), "utf8"));

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} yq matches native test semantics`, async () => {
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
    const reason = new Error("cancel yq test");
    controller.abort(reason);
    await assert.rejects(shell.exec(`yq 'test("a{1,1000}")'`, {stdin: '"aaa"', signal: controller.signal}), error => error === reason);
    if (runtime === "Rust") {
      const bounded = await shell.exec(`yq 'test("a{1,1000}")'`, {stdin: "a".repeat(1000), limits: {maxLoopIterations: 100}});
      assert.notEqual(bounded.exitCode, 0);
      assert.equal(bounded.stdout, "");
      assert.match(bounded.stderr, /maxSteps/u);
      assert.equal(shell._companion, null);
    }
  } finally {await shell.dispose();}
});
