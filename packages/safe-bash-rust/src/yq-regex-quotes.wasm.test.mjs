import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {readFile} from "node:fs/promises";
import {RustWasmBash} from "./index.js";
const {cases} = JSON.parse(await readFile(new URL("../../safe-bash-command-yq/src/regex-quote-cases.json", import.meta.url), "utf8"));

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} yq matches native quoted literals`, async () => {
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
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [item.exitCode, item.stdout, item.stderr], item.name);
    }
    const controller = new AbortController();
    const reason = new Error("cancel yq quoted literals");
    controller.abort(reason);
    await assert.rejects(shell.exec(`yq 'match("\\\\Q.a\\\\E")'`, {stdin: '"aaa"', signal: controller.signal}), error => error === reason);
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
