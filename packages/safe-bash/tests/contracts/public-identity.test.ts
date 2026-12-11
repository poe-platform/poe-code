import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createDos2unixCommand, createUnix2dosCommand } from "safe-bash-command-dos2unix";
import { writeFileOutput, filesystemOutputBudgets } from "safe-bash-contracts/filesystem-output-budget";
import { yieldTurn } from "safe-bash-contracts/yield";
import { createManagedControlController } from "safe-bash-contracts/signals";
import { createDos2unixCommand as publicDos2unix, createUnix2dosCommand as publicUnix2dos } from "../../src/commands/line-endings/index.js";
import { writeFileOutput as compatibleWrite } from "../../src/contracts/filesystem-output.js";
import { filesystemOutputBudgets as compatibleBudgets } from "../../src/contracts/filesystem-output-budget.js";
import { yieldTurn as compatibleYield } from "../../src/contracts/yield.js";
import { createManagedControlController as compatibleController } from "../../src/fs/creation-mask.js";
import { builtInDirectContextExecutors } from "../../src/commands/internal.js";

const manifest = JSON.parse(await readFile(new URL("../package.json", import.meta.resolve("safe-bash-contracts")), "utf8"));
for (const route of Object.keys(manifest.exports)) {
  const entry = route === "." ? "index" : route.slice(2);
  test(`public ${entry} contracts retain their owning runtime identity`, async () => {
    const owner = await import(`safe-bash-contracts${route === "." ? "" : "/" + entry}`);
    const publicEntry = await import(`../../src/contracts/${entry}.js`);
    for (const [name, value] of Object.entries(owner)) {
      assert.equal(publicEntry[name], value, `${entry}.${name}`);
    }
  });
}

test("line endings share the private registry, diagnostics and file output accounting", () => {
  for (const [facade, implementation] of [[publicDos2unix, createDos2unixCommand], [publicUnix2dos, createUnix2dosCommand]] as const) {
    const command = facade();
    assert.equal(command.name, implementation().name);
    assert.equal(builtInDirectContextExecutors.has(command.execute), true);
    assert.equal(builtInDirectContextExecutors.has(facade({ limits: { maxInputBytes: 1 } }).execute), false);
  }
  assert.equal(compatibleWrite, writeFileOutput);
  assert.equal(compatibleBudgets, filesystemOutputBudgets);
  assert.equal(compatibleYield, yieldTurn);
  assert.equal(compatibleController, createManagedControlController);
});
