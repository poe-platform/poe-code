import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";
import {RustWasmBash} from "./index.js";
const cases = JSON.parse(await readFile(new URL("../tests/fixtures/yq-alias-assignment.json", import.meta.url), "utf8"));

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} yq matches native alias assignment`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const {Shell, agentCommands, createMemoryFileSystem} = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFileSystem()}).use(agentCommands());
  }
  try {
    for (const item of cases) {
      // TypeScript scalar-anchor replacement is tracked separately.
      if (runtime === "TypeScript" && item.rustOnly) continue;
      const args = item.args.map(arg => `'${arg.replaceAll("'", "'\\''")}'`).join(" ");
      const result = await shell.exec(`yq ${args}`, {stdin: item.input});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, item.stdout, ""], `${item.args.join(" ")} on ${item.input}`);
    }
    const input = 'rates: &standard {amount: 7}\ninvoice: *standard\n';
    await shell.exec('cat > /aliases.yaml', {stdin: input});
    const saved = await shell.exec("yq -i '.invoice.amount = 11' /aliases.yaml && yq -o=json -I=0 '[.rates.amount, .invoice.amount]' /aliases.yaml");
    assert.deepEqual([saved.exitCode, saved.stdout, saved.stderr], [0, '[11,11]\n', '']);
    assert.equal((await shell.exec('cat /aliases.yaml')).stdout, 'rates: &standard {amount: 11}\ninvoice: *standard\n');
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
