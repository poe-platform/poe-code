import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";
import {RustWasmBash} from "./index.js";
const cases = JSON.parse(await readFile(new URL("../../safe-bash-command-yq/src/anchor-assignment-cases.json", import.meta.url), "utf8"));

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} yq assigns anchor metadata with native semantics`, async () => {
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
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [item.exitCode, item.stdout, item.stderr], `${item.args.join(" ")} on ${item.input}`);
    }
    for (const item of cases.slice(0, 2)) {
      await shell.exec("cat > /anchors.yaml", {stdin: item.input});
      const args = [...item.args, "-i", "/anchors.yaml"].map(arg => `'${arg.replaceAll("'", "'\\''")}'`).join(" ");
      const saved = await shell.exec(`yq ${args}`);
      assert.deepEqual([saved.exitCode, saved.stdout, saved.stderr], [0, "", ""]);
      assert.equal((await shell.exec("cat /anchors.yaml")).stdout, item.stdout);
      const reloaded = await shell.exec("yq -ojson -I0 . /anchors.yaml");
      assert.deepEqual([reloaded.exitCode, reloaded.stdout, reloaded.stderr], [0, '["b",1]\n', ""]);
    }
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
