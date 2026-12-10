import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";
import cases from "../../safe-bash-command-yq/src/multiline-key-cases.json" with {type: "json"};

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} yq multiline mapping keys`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
  try {
    for (const c of cases) {
      const result = await shell.exec("yq .", {stdin: c.input});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], c.expected, c.input);
      await shell.exec("cat > /doc.yml", {stdin: c.input});
      const saved = await shell.exec("yq -i . /doc.yml; cat /doc.yml");
      assert.deepEqual([saved.exitCode, saved.stdout, saved.stderr], c.expected, c.input);
      const json = await shell.exec("yq -ojson -I0 . /doc.yml");
      assert.deepEqual([json.exitCode, json.stdout, json.stderr], [0, c.json, ""], c.input);
    }
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
