import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";
import {RustWasmBash} from "./index.js";
const cases = JSON.parse(await readFile(new URL("../../safe-bash-command-yq/src/fallback-precedence-cases.json", import.meta.url), "utf8"));

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} yq matches native assignment and fallback precedence`, async () => {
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
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [item.exitCode ?? 0, item.stdout, item.stderr ?? ""], item.args.at(-1));
    }
    assert.equal((await shell.exec("printf 'a: null\\n' > /data.yaml")).exitCode, 0);
    for (const command of ["yq -s .a '.a |= . // 2' /data.yaml", "yq -i '.a |= . // 2' /data.yaml"]) {
      const result = await shell.exec(command);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
      assert.equal((await shell.exec("cat /2.yml")).stdout, "a: 2\n");
    }
    assert.equal((await shell.exec("cat /data.yaml")).stdout, "a: 2\n");
    for (const [expression, expected] of [[".a |= . // 2", '{"a":null}\n'], [".a |= (. // 2)", '{"a":2}\n'], [".a = .a // 2", '{"a":null}\n'], [".a = (.a // 2)", '{"a":2}\n']]) {
      const result = await shell.exec(`jq -c '${expression}'`, {stdin: '{"a":null}'});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, expected, ""]);
    }
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
