import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";
import cases from "../../safe-bash-command-yq/src/env-document-cases.json" with {type: "json"};
import headerCases from "../../safe-bash-command-yq/src/env-header-cases.json" with {type: "json"};

import metadataCases from "../../safe-bash-command-yq/src/env-metadata-cases.json" with {type: "json"};

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} yq retains the first environment YAML document`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
  try {
    for (const item of [...cases, ...headerCases, ...metadataCases]) {
      const args = item.args.map(arg => `'${arg.replaceAll("'", "'\\''")}'`).join(" ");
      const result = await shell.exec(`yq ${args}`, {env: item.env, stdin: item.input ?? ""});
      const label = `${args} with ${JSON.stringify(item.env)}`;
      assert.deepEqual([result.exitCode, result.stdout], [item.exitCode, item.stdout], label);
      if (item.exitCode) assert.ok(result.stderr.length > 0, label);
      else assert.equal(result.stderr, "", label);
    }
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
