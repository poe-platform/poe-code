import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";
import {RustWasmBash} from "./index.js";
const cases = JSON.parse(await readFile(new URL("../../safe-bash-command-yq/src/empty-json-cases.json", import.meta.url), "utf8"));

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} yq matches native empty JSON inputs`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
  const quote = value => `'${value.replaceAll("'", "'\\''")}'`;
  try {
    for (const item of cases) {
      for (const [path, content] of Object.entries(item.files ?? {})) {
        assert.equal((await shell.exec(`printf %s ${quote(content)} > ${quote(path)}`)).exitCode, 0);
      }
      const args = item.args.map(quote).join(" ");
      const result = await shell.exec(`yq ${args}`, {stdin: item.input});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [item.exitCode, item.stdout, item.stderr], args);
      for (const [path, expected] of Object.entries(item.expectedFiles ?? {})) {
        const file = await shell.exec(`cat ${quote(path)}`);
        assert.deepEqual([file.exitCode, file.stdout, file.stderr], [0, expected, ""], path);
      }
    }
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
