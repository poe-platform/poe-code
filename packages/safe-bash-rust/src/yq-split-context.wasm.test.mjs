import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";
import {RustWasmBash} from "./index.js";
const cases = JSON.parse(await readFile(new URL("../../safe-bash-command-yq/src/split-context-cases.json", import.meta.url), "utf8"));

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} yq matches native split filename context`, async () => {
  for (const item of cases) {
    let shell;
    if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
    else {
      const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
      shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
    }
    try {
      const args = item.args.map(arg => `'${arg.replaceAll("'", "'\\''")}'`).join(" ");
      const result = await shell.exec(`yq ${args}`, {stdin: item.input});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [item.exitCode, item.stdout, item.stderr], args);
      for (const [path, expected] of Object.entries(item.files)) {
        const result = await shell.exec(`cat '/${path.replaceAll("'", "'\\''")}'`);
        assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, expected, ""], path);
      }
      if (item.args.includes('"first", "second"')) assert.equal((await shell.exec("test -e /second.json")).exitCode, 1);
      if (Object.keys(item.files).length === 0) assert.equal((await shell.exec("test -e /a.yml")).exitCode, 1);
      if (runtime === "Rust") assert.equal(shell._companion, null);
    } finally {await shell.dispose();}
  }
});
