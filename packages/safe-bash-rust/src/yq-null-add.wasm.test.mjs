import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";
import {RustWasmBash} from "./index.js";
const cases = JSON.parse(await readFile(new URL("../../safe-bash-command-yq/src/null-add-cases.json", import.meta.url), "utf8"));

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} yq matches native null addition and protects files on failure`, async () => {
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
    for (const [value, error] of [
      ["2", "!!int cannot be added to !!null"],
      ["!custom 2", "!!int cannot be added to !!null"],
      ['!custom "2"', "!!int cannot be added to !!null"],
      ["!custom 1.20", "!!float cannot be added to !!null"],
      ["!custom true", "!!bool cannot be added to !!null"],
      ["!custom null", "!!null cannot be added to !!null"],
      ["1.20", "!!float cannot be added to !!null"],
      ["true", "!!bool cannot be added to !!null"],
      ["{x: 1}", "!!null (b) cannot be added to a !!map (a)"],
    ]) {
      const input = `a: ${value}\nb: null\n`;
      assert.equal((await shell.exec(`printf '%s' '${input}' > /data.yaml; printf 'keep\\n' > /result.yml`)).exitCode, 0);
      for (const args of ["-i", "-i -ojson -I0", `-s '"result"'`]) {
        const result = await shell.exec(`yq ${args} '.a += .b' /data.yaml`);
        assert.deepEqual([result.exitCode, result.stdout, result.stderr], [1, "", `Error: ${error}\n`]);
        assert.equal((await shell.exec("cat /data.yaml")).stdout, input);
        assert.equal((await shell.exec("cat /result.yml")).stdout, "keep\n");
      }
      const saved = await shell.exec("yq -i '.b += .a' /data.yaml");
      assert.deepEqual([saved.exitCode, saved.stdout, saved.stderr], [0, "", ""]);
      assert.equal((await shell.exec("cat /data.yaml")).stdout, `a: ${value}\nb: ${value}\n`);
    }
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
