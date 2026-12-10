import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";
import {RustWasmBash} from "./index.js";
const cases = JSON.parse(await readFile(new URL("../../safe-bash-command-yq/src/to-json-cases.json", import.meta.url), "utf8"));

cases.push(...JSON.parse(await readFile(new URL("../../safe-bash-command-yq/src/json-merge-cases.json", import.meta.url), "utf8")));

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} yq matches native to_json`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
  try {
    for (const item of cases) {
      const args = item.args.map(arg => `'${arg.replaceAll("'", "'\\''")}'`).join(" ");
      const result = await shell.exec(`yq ${args}`, {stdin: item.input, env: item.env});
      if (item.warning) {
        assert.ok(result.stderr.includes("--yaml-fix-merge-anchor-to-spec is false"), result.stderr);
        result.stderr = "";
      }
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [item.exitCode, item.stdout, item.stderr], `${item.args.join(" ")} on ${item.input}`);
    }
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});

test("Rust yq JSON merge expansion bounds output and cycles", async () => {
  const cases = JSON.parse(await readFile(new URL("../../safe-bash-command-yq/src/json-merge-errors.json", import.meta.url), "utf8"));
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    for (const item of cases) {
      const args = item.args.map(arg => `'${arg.replaceAll("'", "'\\''")}'`).join(" ");
      if (item.maxOutputBytes !== null) {
        await assert.rejects(shell.exec(`yq ${args}`, {stdin: item.input, limits: {maxOutputBytes: item.maxOutputBytes}}),
          {name: "ShellLimitError", limit: "maxOutputBytes"});
      } else {
        const result = await shell.exec(`yq ${args}`, {stdin: item.input});
        assert.notEqual(result.exitCode, 0);
        assert.equal(result.stdout, "");
        assert.ok(item.error.some(message => result.stderr.includes(message)), result.stderr);
      }
    }
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
