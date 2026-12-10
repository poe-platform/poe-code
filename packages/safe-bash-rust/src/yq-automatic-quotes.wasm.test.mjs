import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {parse} from "yaml";
import {RustWasmBash} from "./index.js";
import cases from "../../safe-bash-command-yq/src/automatic-quotes-cases.json" with {type: "json"};

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} yq automatic quotes matches native presentation`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
  try {
    for (const c of cases) {
      const command = "yq " + c.args.map(arg => "'" + arg.replaceAll("'", "'\\''") + "'").join(" ");
      const result = await shell.exec(command, {stdin: c.input});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], c.expected, command + "\n" + c.input);
      assert.deepEqual(parse(result.stdout), JSON.parse(c.json));
    }
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
