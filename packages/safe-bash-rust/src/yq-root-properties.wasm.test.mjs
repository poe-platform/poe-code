import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";
import {RustWasmBash} from "./index.js";
const cases = JSON.parse(await readFile(new URL("../../safe-bash-command-yq/src/root-properties-cases.json", import.meta.url), "utf8"));

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} yq preserves values and output for root properties`, async () => {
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
    for (const [input, options, expected] of [
      ["&xs\n- 1\n- 2\n", "", "&xs\n- 1\n- 2\n"],
      ["&empty\n", "--unwrapScalar=false", "&empty\n"],
    ]) {
      const quoted = input.replaceAll("'", "'\\''");
      assert.equal((await shell.exec(`printf '%s' '${quoted}' > /data.yaml`)).exitCode, 0);
      for (const command of [`yq ${options} -s '"result"' . /data.yaml`, `yq ${options} -i . /data.yaml`]) {
        const result = await shell.exec(command);
        assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
        assert.equal((await shell.exec("cat /result.yml")).stdout, expected);
      }
      assert.equal((await shell.exec("cat /data.yaml")).stdout, expected);
      assert.equal((await shell.exec(`yq -0 ${options} . /data.yaml`)).stdout, `${expected.slice(0, -1)}\0`);
    }
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
