import assert from "node:assert/strict";
import { test } from "node:test";
import { Shell, agentCommands, createMemoryFuseFileSystem } from "../../src/index.js";

for (const declaration of [
  "readonly -A jobs=([one]=first [two]=second)",
  "readonly -A jobs=(one first two second)",
  "readonly -A 'jobs=([one]=first [two]=second)'",
  "readonly -aA jobs=([one]=first [two]=second)",
  "readonly -A -a jobs=([one]=first [two]=second)",
  "option=-A; readonly \"$option\" jobs=([one]=first [two]=second)",
  "readonly -A jobs=([one]=old) jobs=([one]=first [two]=second)",
  "declare -A jobs=([one]=first); readonly -A jobs+=([two]=second)",
]) {
  test(`readonly associative keys: ${declaration}`, async context => {
    const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(agentCommands());
    context.after(() => shell.dispose());
    const result = await shell.exec(`${declaration}; echo "$? [\${jobs[one]}] [\${jobs[two]}] \${#jobs[@]}"`);
    assert.equal(result.stdout, "0 [first] [second] 2\n");
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0, result.stderr);
  });
}

for (const write of ["jobs[one]=changed", "jobs[two]+=changed", "jobs=([one]=changed)", "unset 'jobs[one]'", "unset jobs"]) {
  test(`readonly associative array rejects ${write}`, async context => {
    const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(agentCommands());
    context.after(() => shell.dispose());
    const session = shell.createSession();
    context.after(() => session.dispose());
    const declared = await session.exec("readonly -A jobs=([one]=first [two]=second)");
    assert.equal(declared.exitCode, 0);
    assert.equal(declared.stderr, "");
    const rejected = await session.exec(write);
    assert.equal(rejected.exitCode, 1);
    assert.ok(rejected.stderr.includes("readonly"), rejected.stderr);
    const retained = await session.exec('echo "[${jobs[one]}] [${jobs[two]}] ${#jobs[@]}"');
    assert.equal(retained.stdout, "[first] [second] 2\n");
    assert.equal(retained.stderr, "");
    assert.equal(retained.exitCode, 0);
  });
}

for (const declaration of ["readonly -A jobs", "readonly -A jobs=value", "jobs=value; readonly -A jobs"]) {
  test(`readonly associative declaration and listing: ${declaration}`, async context => {
    const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(agentCommands());
    context.after(() => shell.dispose());
    const result = await shell.exec(`${declaration}; readonly -a indexed=(first second); readonly -Ap`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.ok(result.stdout.startsWith("declare -Ar jobs="), result.stdout);
    assert.ok(!result.stdout.includes("indexed"), result.stdout);
    if (declaration.includes("value")) assert.ok(result.stdout.includes('[0]="value"'), result.stdout);
  });
}
