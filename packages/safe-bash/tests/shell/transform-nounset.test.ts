import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { setup } from "./helpers.js";

// Recorded GNU Bash 5.2.21: an unset scalar transform under set -u emits
// no stdout and exits 127 before the following publication command.
// Shell.exec uses its existing fatal nounset status of 1.
for (const transform of ["K", "k", "A", "a", "Q"]) {
  for (const declaration of ["unset x", "declare -x x", "x=([2]=present)"]) {
    test(`nounset stops before @${transform} publication: ${declaration}`, async t => {
      const { shell, fs } = setup({ env: { LC_ALL: "C" } });
      t.after(() => shell.dispose());
      await writeFuseFile(fs, "/publication", Buffer.from("pending\n"));
      const result = await shell.exec(`set -u; ${declaration}; say "\${x@${transform}}"; say published > /publication; say published`);
      assert.equal(result.stdout, "");
      assert.equal(result.exitCode, 1);
      assert.equal(result.stderr, "shell: line 1: x: unbound variable\n");
      assert.equal(Buffer.from(await readFuseFile(fs, "/publication")).toString(), "pending\n");
    });
  }
}

for (const transform of ["A", "a"]) {
  for (const [declaration, parameter] of [
    ["x=(present)", "x[2]"],
    ["declare -A x=([key]=present)", "x[missing]"],
    ["unset x", "x"],
  ]) test(`nounset checks assignment expansion @${transform}: ${parameter}`, async t => {
    const { shell } = setup();
    t.after(() => shell.dispose());
    const result = await shell.exec(`set -u; ${declaration}; output="\${${parameter}@${transform}}"; say published`);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, `shell: line 1: ${parameter}: unbound variable\n`);
  });

  test(`nounset @${transform} evaluates an element subscript once`, async t => {
    const { shell } = setup();
    t.after(() => shell.dispose());
    const result = await shell.exec(`set -u; x=(value); i=0; args "\${x[i++]@${transform}}" "$i"`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.deepEqual(JSON.parse(result.stdout), [transform === "A" ? "declare -a x='value'" : "a", "1"]);
  });

  test(`@${transform} preserves empty values and optional member expansions`, async t => {
    const { shell } = setup();
    t.after(() => shell.dispose());
    const result = await shell.exec(`set -u; x=; value="\${x@${transform}}"; unset x; value="\${x[@]@${transform}}"; set +u; value="\${x@${transform}}"; say published`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "published\n");
  });
}
