import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { agentCommands } from "../../src/index.js";
import { setup } from "./helpers.js";

// Recorded GNU Bash 5.2: quoted indirect star expansion of an absent or empty
// array fails with "!ref: unbound variable" and status 127. Shell.exec uses 1.
for (const initialize of ["unset rows", "rows=()", "declare -A rows=()"]) {
  for (const expansion of ['x="${!ref}"', 'say "${!ref}"']) {
    test(`nounset stops indirect star publication: ${initialize}, ${expansion}`, async t => {
      const { shell, fs } = setup();
      t.after(() => shell.dispose());
      await writeFuseFile(fs, "/publication", Buffer.from("pending\n"));
      const result = await shell.exec(`set -u; ${initialize}; ref="rows[*]"; ${expansion}; say published > /publication; say published`);
      assert.equal(result.stdout, "");
      assert.equal(result.exitCode, 1);
      assert.equal(result.stderr, "shell: line 1: !ref: unbound variable\n");
      assert.equal(Buffer.from(await readFuseFile(fs, "/publication")).toString(), "pending\n");
    });
  }
}

for (const [source, expected] of [
  ['set -u; ref="rows[*]"; x=${!ref}', ""],
  ['set +u; ref="rows[*]"; x="${!ref}"', ""],
  ['set -u; x="${rows[*]}"', ""],
  ['set -u; ref="rows[@]"; x="${!ref}"', ""],
  ['set -u; ref="rows[*]"; x="${!ref:-fallback}"', "fallback"],
  ['set -u; rows=(); ref="rows[*]"; x="${!ref:-fallback}"', "fallback"],
  ['set -u; rows=(one two); ref="rows[*]"; x="${!ref}"', "one two"],
  ['set -u; rows=(""); ref="rows[*]"; x="${!ref}"', ""],
  ['set -u; rows=([3]=present); ref="rows[*]"; x="${!ref}"', "present"],
  ['set -u; rows=(one two); ref="rows[*]"; x="${!ref:4}"', ""],
] as const) {
  test(`indirect star nounset preserves allowed expansion: ${source}`, async t => {
    const { shell } = setup();
    t.after(() => shell.dispose());
    const result = await shell.exec(`${source}; args "$x"; say published`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, `${JSON.stringify([expected])}published\n`);
  });
}

test("bash -c returns the indirect star nounset status", async t => {
  const { shell } = setup();
  shell.use(agentCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec('bash -c \'set -u; ref="rows[*]"; x="${!ref}"; echo published\'');
  assert.equal(result.exitCode, 127);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "bash: line 1: !ref: unbound variable\n");
});
